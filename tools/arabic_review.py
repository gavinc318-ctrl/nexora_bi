#!/usr/bin/env python3
"""Arabic review sheet: export every Arabic text of the portal into one workbook, and import the reviewed workbook back.

Mac side 2026-12-01, item seven: Arabic texts stay drafts during development and are reviewed once, after the texts
freeze. The sheet gathers them from where they live:

  ui:<key>                 interface texts   src/portal/src/locales/{en,ar}.json
  metric:<code>            metric names      metrics/metrics.yaml          name_ar / name_ar_state
  report:<id>.title        report titles     reports/<id>.yaml             title.ar / title_ar_state
  report:<id>.view<n>      panel titles      reports/<id>.yaml             views[n].title.ar
  report:<id>.source_note  source notes      reports/<id>.yaml             source_note.ar
  member:<dim>.<member>    member names      metrics/marts.yaml            member_labels.<dim>.<member>.ar / ar_state

Interface texts have no state field of their own; a confirmed interface text is recorded in
src/portal/src/locales/ar-review.json as {key: {en, ar}} -- confirmed while both still match (an English text changed
after the review, or an Arabic text edited by hand, makes it a draft again). The portal does not read that file.

Arabic plurals have six forms (zero, one, two, few, many, other); English has two. For every plural key the sheet also
lists the Arabic forms the language file does not have yet, with an empty draft, so the reviewer supplies them.

Usage:
  python3 tools/arabic_review.py export review.xlsx
  python3 tools/arabic_review.py import review.xlsx [--dry-run]

Import takes a row only when its "Reviewed Arabic" cell is filled: the text is written and its state set to
confirmed. A row whose English text no longer matches the repository is refused (the text changed after the export).
Every file is re-parsed after editing and compared with what was meant to be written; nothing is written on a mismatch.
Development tool: not delivered, not in MANIFEST. Needs python3-openpyxl and python3-yaml.
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

import openpyxl
import yaml
from openpyxl.styles import Alignment, Font, PatternFill, Protection
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parent.parent
LOCALES = ROOT / "src/portal/src/locales"
PORTAL_SRC = ROOT / "src/portal/src"
METRICS = ROOT / "metrics/metrics.yaml"
MARTS = ROOT / "metrics/marts.yaml"
REPORTS = ROOT / "reports"
UI_REVIEW = LOCALES / "ar-review.json"

PAGES = {"Shell": "Every page (header, menu)", "App": "Every page", "Home": "Home page",
         "Catalogue": "Report catalogue", "ReportView": "Report pages", "MetricDictionary": "Metric dictionary"}
ARABIC_PLURALS = ["zero", "one", "two", "few", "many", "other"]
PLURAL_HINT = {"zero": "count = 0", "one": "count = 1", "two": "count = 2", "few": "count 3-10 (and 103-110 ...)",
               "many": "count 11-99 (and 111-199 ...)", "other": "count 100-102, and others"}
PLACEHOLDER = re.compile(r"\{\{\s*(\w+)\s*\}\}")
COLUMNS = ["Key", "Kind", "English", "Arabic draft", "State", "Appears on", "Reviewed Arabic", "Reviewer note"]
REVIEWED, NOTE = 7, 8   # 1-based columns the reviewer fills


# ---------------------------------------------------------------- reading the texts

def flatten(d: dict, prefix: str = "") -> dict[str, str]:
    out = {}
    for k, v in d.items():
        if isinstance(v, dict):
            out.update(flatten(v, f"{prefix}{k}."))
        else:
            out[f"{prefix}{k}"] = v
    return out


def ui_usage() -> dict[str, set[str]]:
    """key or 'prefix.' -> pages, from the t('...') calls in the portal source."""
    use: dict[str, set[str]] = {}
    for f in PORTAL_SRC.rglob("*.ts*"):
        page = PAGES.get(f.stem)
        if not page:
            continue
        for m in re.finditer(r"\bt\(\s*([`'\"])(.*?)\1", f.read_text(encoding="utf-8")):
            key = m.group(2)
            if "${" in key:
                key = key.split("${")[0]   # a dynamic key: everything under its prefix
            use.setdefault(key, set()).add(page)
    return use


def pages_of(key: str, use: dict[str, set[str]]) -> str:
    base = re.sub(r"_(zero|one|two|few|many|other)$", "", key)
    pages = set()
    for k, p in use.items():
        if k in (key, base) or (k.endswith(".") and key.startswith(k)):
            pages |= p
    return "; ".join(sorted(pages)) or "(no use found in the portal source)"


def report_docs() -> dict[str, dict]:
    return {p.stem: yaml.safe_load(p.read_text(encoding="utf-8")) for p in sorted(REPORTS.glob("*.yaml"))}


def collect() -> list[dict]:
    rows = []
    en = flatten(json.loads((LOCALES / "en.json").read_text(encoding="utf-8")))
    ar = flatten(json.loads((LOCALES / "ar.json").read_text(encoding="utf-8")))
    reviewed = json.loads(UI_REVIEW.read_text(encoding="utf-8")) if UI_REVIEW.exists() else {}
    use = ui_usage()
    for key, text in en.items():
        r = reviewed.get(key)
        state = "confirmed" if r and r.get("en") == text and r.get("ar") == ar.get(key) else "draft"
        rows.append({"key": f"ui:{key}", "kind": "Interface text", "en": text, "ar": ar.get(key, ""), "state": state,
                     "where": pages_of(key, use)})
    # The Arabic plural forms English does not have
    for base in sorted({k[:-6] for k in en if k.endswith("_other")}):
        for form in ARABIC_PLURALS:
            key = f"{base}_{form}"
            if key in en:
                continue
            r = reviewed.get(key)
            state = "confirmed" if r and r.get("ar") == ar.get(key) and key in ar else "draft"
            rows.append({"key": f"ui:{key}", "kind": f"Interface text, Arabic plural form '{form}' ({PLURAL_HINT[form]})",
                         "en": en[f"{base}_other"], "ar": ar.get(key, ""), "state": state, "where": pages_of(key, use)})

    docs = report_docs()
    uses_metric: dict[str, list[str]] = {}
    uses_dim: dict[str, list[str]] = {}
    for rid, d in docs.items():
        for q in (d.get("queries") or {}).values():
            for m in q.get("metrics", []):
                uses_metric.setdefault(m, []).append(rid)
            for dim in q.get("dimensions", []):
                uses_dim.setdefault(dim, []).append(rid)

    for m in yaml.safe_load(METRICS.read_text(encoding="utf-8"))["metrics"]:
        where = ["Metric dictionary"] + sorted(set(uses_metric.get(m["code"], [])))
        rows.append({"key": f"metric:{m['code']}", "kind": "Metric name", "en": m["name_en"], "ar": m["name_ar"],
                     "state": m["name_ar_state"], "where": "; ".join(where)})

    for rid, d in docs.items():
        rows.append({"key": f"report:{rid}.title", "kind": "Report title", "en": d["title"]["en"],
                     "ar": d["title"].get("ar") or "", "state": d["title_ar_state"],
                     "where": f"Report catalogue; {rid}"})
        for n, v in enumerate(d.get("views") or []):
            if v.get("title"):
                rows.append({"key": f"report:{rid}.view{n}", "kind": "Panel title", "en": v["title"]["en"],
                             "ar": v["title"].get("ar") or "", "state": "confirmed" if v["title"].get("ar") else "draft",
                             "where": rid})
        if d.get("source_note"):
            rows.append({"key": f"report:{rid}.source_note", "kind": "Source note", "en": d["source_note"]["en"],
                         "ar": d["source_note"].get("ar") or "",
                         "state": "confirmed" if d["source_note"].get("ar") else "draft",
                         "where": f"{rid} (shown on the page and printed)"})

    for table, t in yaml.safe_load(MARTS.read_text(encoding="utf-8"))["tables"].items():
        for dim, members in (t.get("member_labels") or {}).items():
            for member, lab in members.items():
                key = f"member:{dim}.{member}"
                if any(r["key"] == key for r in rows):
                    continue   # the same dimension labelled on two tables
                rows.append({"key": key, "kind": f"Name of a value of '{dim}'", "en": lab["en"], "ar": lab["ar"],
                             "state": lab["ar_state"], "where": "; ".join(sorted(set(uses_dim.get(dim, [])))) or table})
    return rows


# ---------------------------------------------------------------- export

def export(path: Path) -> None:
    rows = collect()
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Review"
    ws.append(COLUMNS)
    rtl = Alignment(horizontal="right", vertical="top", wrap_text=True, readingOrder=2)
    ltr = Alignment(horizontal="left", vertical="top", wrap_text=True, readingOrder=1)
    fill = PatternFill("solid", fgColor="FFF8DC")
    for r in rows:
        ws.append([r["key"], r["kind"], r["en"], r["ar"], r["state"], r["where"], None, None])
    for c in ws[1]:
        c.font = Font(bold=True)
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = rtl if c.column in (4, REVIEWED) else ltr
            if c.column in (REVIEWED, NOTE):
                c.protection = Protection(locked=False)
                c.fill = fill
    for col, width in zip("ABCDEFGH", (34, 30, 48, 48, 11, 34, 48, 34)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "C2"
    ws.auto_filter.ref = ws.dimensions
    # Only the reviewer's two columns can be typed into (no password: this guards against slips, not people)
    ws.protection.sheet = True
    ws.protection.autoFilter = False
    ws.protection.sort = False

    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    info = wb.create_sheet("Instructions")
    for line in [
        ["OSS911 BI portal -- Arabic text review"],
        [f"Exported {datetime.date.today().isoformat()} from commit {commit or 'unknown'}; {len(rows)} texts, "
         f"{sum(r['state'] == 'draft' for r in rows)} of them drafts."],
        [],
        ["Fill in column G, 'Reviewed Arabic', for every text you review -- also when the draft is right (copy it)."],
        ["A row left empty in column G stays a draft. Column H is for questions and remarks."],
        ["Keep the placeholders exactly as they are: {{count}}, {{value}}, {{version}}, {{columns}}."],
        ["Numbers are always shown in Western digits (0-9); dates are year-month-day."],
        ["'Arabic plural form' rows: Arabic needs six forms where English has two; the English column shows the"],
        ["general English text. zero = 0; one = 1; two = 2; few = 3-10; many = 11-99; other = 100 and above."],
        ["Metric names are fixed in meaning; the 'Appears on' column lists the reports that show the text."],
        ["Columns A-F are protected against accidental edits (no password)."],
    ]:
        info.append(line)
    info.column_dimensions["A"].width = 120
    info["A1"].font = Font(bold=True, size=13)
    ws.data_validations.dataValidation.append(dv := DataValidation(type="textLength", operator="lessThan", formula1="500"))
    dv.add(f"G2:G{len(rows) + 1}")
    wb.save(path)
    print(f"{path}: {len(rows)} texts, {sum(r['state'] == 'draft' for r in rows)} drafts, "
          f"{sum(not r['ar'] for r in rows)} without an Arabic text yet")


# ---------------------------------------------------------------- import

class Refused(Exception):
    pass


def _q(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)   # a JSON string is a YAML double-quoted scalar


def _set_flow(line: str, key: str, value: str) -> str:
    """Set `key: value` inside a one-line flow mapping {..., key: ..., ...}."""
    pat = re.compile(r"(\b" + re.escape(key) + r":\s*)(null|\"(?:[^\"\\]|\\.)*\"|[^,}]*?)(\s*[,}])")
    hits = list(pat.finditer(line))
    if len(hits) != 1:
        raise Refused(f"cannot place {key} in: {line.strip()}")
    h = hits[0]
    return line[:h.start(2)] + value + line[h.end(2):]


def _block_line(lines: list[str], start: int, end: int, pattern: str) -> int:
    hits = [i for i in range(start, end) if re.match(pattern, lines[i])]
    if len(hits) != 1:
        raise Refused(f"expected one line matching {pattern!r} in lines {start + 1}-{end}, found {len(hits)}")
    return hits[0]


def apply_metrics(lines: list[str], code: str, ar: str) -> None:
    starts = [i for i, l in enumerate(lines) if re.match(r"\s*- code:\s*", l)]
    begin = _block_line(lines, 0, len(lines), rf"\s*- code:\s*{re.escape(code)}\s*$")
    end = next((s for s in starts if s > begin), len(lines))
    i = _block_line(lines, begin, end, r"\s*name_ar:")
    lines[i] = re.sub(r"(name_ar:\s*).*$", lambda m: m.group(1) + _q(ar), lines[i])
    j = _block_line(lines, begin, end, r"\s*name_ar_state:")
    lines[j] = re.sub(r"(name_ar_state:\s*)\w+", r"\1confirmed", lines[j])


def apply_report(lines: list[str], part: str, ar: str) -> None:
    if part == "title":
        i = _block_line(lines, 0, len(lines), r"title:\s*\{")
        lines[i] = _set_flow(lines[i], "ar", _q(ar))
        j = _block_line(lines, 0, len(lines), r"title_ar_state:")
        lines[j] = re.sub(r"(title_ar_state:\s*)\w+", r"\1confirmed", lines[j])
    elif part == "source_note":
        i = _block_line(lines, 0, len(lines), r"source_note:\s*\{")
        lines[i] = _set_flow(lines[i], "ar", _q(ar))
    else:
        n = int(part[4:])
        views = _block_line(lines, 0, len(lines), r"views:\s*$")
        items = [i for i in range(views + 1, len(lines)) if re.match(r"  - ", lines[i])]
        top = next((i for i in range(views + 1, len(lines)) if re.match(r"\S", lines[i])), len(lines))
        items = [i for i in items if i < top]
        begin, end = items[n], (items[n + 1] if n + 1 < len(items) else top)
        i = _block_line(lines, begin, end, r"(  - |    )title:\s*\{")
        lines[i] = _set_flow(lines[i], "ar", _q(ar))


def apply_member(lines: list[str], dim: str, member: str, ar: str) -> int:
    done = 0
    for i, l in enumerate(lines):
        if re.match(r"\s+member_labels:\s*$", l):
            ind = len(l) - len(l.lstrip())
            end = next((k for k in range(i + 1, len(lines)) if lines[k].strip() and not lines[k].lstrip().startswith("#")
                        and len(lines[k]) - len(lines[k].lstrip()) <= ind), len(lines))
            d = next((k for k in range(i + 1, end) if re.match(rf"\s+{re.escape(dim)}:\s*$", lines[k])), None)
            if d is None:
                continue
            dind = len(lines[d]) - len(lines[d].lstrip())
            dend = next((k for k in range(d + 1, end) if lines[k].strip()
                         and len(lines[k]) - len(lines[k].lstrip()) <= dind), end)
            k = _block_line(lines, d + 1, dend, rf"\s+{re.escape(member)}:\s*\{{")
            lines[k] = _set_flow(_set_flow(lines[k], "ar", _q(ar)), "ar_state", "confirmed")
            done += 1
    if not done:
        raise Refused(f"member_labels {dim}.{member} not found")
    return done


def set_nested(d: dict, key: str, value: str) -> None:
    *path, last = key.split(".")
    for p in path:
        d = d.setdefault(p, {})
    d[last] = value


def import_(path: Path, dry_run: bool) -> int:
    current = {r["key"]: r for r in collect()}
    ws = openpyxl.load_workbook(path)["Review"]
    head = [c.value for c in ws[1]]
    if head[:len(COLUMNS)] != COLUMNS:
        print(f"{path}: not a review sheet (columns {head})", file=sys.stderr)
        return 2

    taken, refused, untouched = [], [], 0
    for row in ws.iter_rows(min_row=2, values_only=True):
        key, en, reviewed = row[0], row[2], row[REVIEWED - 1]
        if not key:
            continue
        reviewed = (reviewed or "").strip() if isinstance(reviewed, str) else (str(reviewed) if reviewed is not None else "")
        if not reviewed:
            untouched += 1
            continue
        cur = current.get(key)
        if cur is None:
            refused.append((key, "no such text in the repository any more"))
        elif cur["en"] != en:
            refused.append((key, f"English changed since the export: now {cur['en']!r}"))
        elif (set(PLACEHOLDER.findall(reviewed)) - set(PLACEHOLDER.findall(cur["en"]))
              if re.search(r"_(zero|one|two|few|many|other)$", key)
              else sorted(PLACEHOLDER.findall(reviewed)) != sorted(PLACEHOLDER.findall(cur["en"]))):
            # A plural form may leave the number out ("one call"), never bring in one the code does not pass
            refused.append((key, f"placeholders differ from the English: {PLACEHOLDER.findall(cur['en'])}"))
        elif re.search(r"[٠-٩۰-۹]", reviewed):
            refused.append((key, "Eastern Arabic digits (the portal shows Western digits)"))
        else:
            taken.append((key, reviewed, cur))

    files: dict[Path, list[str]] = {}
    expect: list[tuple[str, str]] = []
    ui = json.loads((LOCALES / "ar.json").read_text(encoding="utf-8"))
    ui_review = json.loads(UI_REVIEW.read_text(encoding="utf-8")) if UI_REVIEW.exists() else {}
    ui_changed = False

    def text_of(p: Path) -> list[str]:
        if p not in files:
            files[p] = p.read_text(encoding="utf-8").split("\n")
        return files[p]

    for key, ar, cur in taken:
        kind, name = key.split(":", 1)
        try:
            if kind == "ui":
                set_nested(ui, name, ar)
                ui_review[name] = {"en": cur["en"] if not cur["kind"].startswith("Interface text, Arabic plural") else None,
                                   "ar": ar}
                ui_changed = True
            elif kind == "metric":
                apply_metrics(text_of(METRICS), name, ar)
            elif kind == "report":
                rid, part = name.split(".", 1)
                apply_report(text_of(REPORTS / f"{rid}.yaml"), part, ar)
            elif kind == "member":
                dim, member = name.split(".", 1)
                apply_member(text_of(MARTS), dim, member, ar)
            expect.append((key, ar))
        except Refused as e:
            refused.append((key, str(e)))

    # Check: the edited files, parsed again, give exactly the reviewed texts -- before anything is written
    new = {p: "\n".join(ls) for p, ls in files.items()}
    try:
        parsed = {p: yaml.safe_load(t) for p, t in new.items()}
    except yaml.YAMLError as e:
        print(f"an edited file no longer parses; nothing written: {e}", file=sys.stderr)
        return 1
    mismatch = []
    for key, ar in expect:
        kind, name = key.split(":", 1)
        if kind == "metric":
            m = next(m for m in parsed[METRICS]["metrics"] if m["code"] == name)
            ok = m["name_ar"] == ar and m["name_ar_state"] == "confirmed"
        elif kind == "report":
            rid, part = name.split(".", 1)
            d = parsed[REPORTS / f"{rid}.yaml"]
            v = d["title"] if part == "title" else d["source_note"] if part == "source_note" else d["views"][int(part[4:])]["title"]
            ok = v["ar"] == ar and (part != "title" or d["title_ar_state"] == "confirmed")
        elif kind == "member":
            dim, member = name.split(".", 1)
            labs = [t["member_labels"][dim][member] for t in parsed[MARTS]["tables"].values()
                    if member in (t.get("member_labels") or {}).get(dim, {})]
            ok = bool(labs) and all(lab["ar"] == ar and lab["ar_state"] == "confirmed" for lab in labs)
        else:
            ok = True
        if not ok:
            mismatch.append(key)
    if mismatch:
        print(f"edit check failed for {mismatch}; nothing written", file=sys.stderr)
        return 1

    for key, why in refused:
        print(f"refused  {key}: {why}")
    print(f"{len(expect)} taken, {len(refused)} refused, {untouched} not reviewed (left as they are)")
    if dry_run:
        print("dry run: nothing written")
        return 1 if refused else 0
    for p, t in new.items():
        p.write_text(t, encoding="utf-8")
    if ui_changed:
        (LOCALES / "ar.json").write_text(json.dumps(ui, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        UI_REVIEW.write_text(json.dumps(dict(sorted(ui_review.items())), ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8")
    print("written: " + ", ".join(str(p.relative_to(ROOT)) for p in list(new) + ([LOCALES / "ar.json", UI_REVIEW] if ui_changed else [])))
    return 1 if refused else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export")
    e.add_argument("xlsx", type=Path)
    i = sub.add_parser("import")
    i.add_argument("xlsx", type=Path)
    i.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    if a.cmd == "export":
        export(a.xlsx)
        return 0
    return import_(a.xlsx, a.dry_run)


if __name__ == "__main__":
    sys.exit(main())
