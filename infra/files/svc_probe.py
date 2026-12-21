"""Call the query API as test users, the way the front end will (60-svc.yml's verification).

Usage:  python3 svc_probe.py < spec.json       (standard library only)
spec: {"token_url", "client", "svc_base", "users": {name: password}, "probe": [names]}
For each probed user: log in through the realm (password grant, development only), POST /v1/query for M-C09 by
agent, and print "<user>|<status>|<agents>|<first agents>|<row scope>" or "<user>|<status>|<error code>"; then
GET /v1/reports and GET /v1/reports/R-21 (DD-102), and print "<user>|reports|<ids>|R-21:<status>[:<error code>]".
With "admin_base" (and "front_base", the HTTP front end) in the spec, the administration API (step 11): for each user
of "admin_probe" GET /v1/admin/status, directly and through the front end, and print
"<user>|admin|<where>|<status>|<sources>|alerts:<available>" or "<user>|admin|<where>|<status>|<error code>".
"""

import json
import sys
import urllib.error
import urllib.parse
import urllib.request

spec = json.load(sys.stdin)


def token(user):
    data = urllib.parse.urlencode({"grant_type": "password", "client_id": spec["client"], "username": user,
                                   "password": spec["users"][user]}).encode()
    with urllib.request.urlopen(urllib.request.Request(spec["token_url"], data=data), timeout=10) as r:
        return json.load(r)["access_token"]


def get(path, tok):
    req = urllib.request.Request(spec["svc_base"] + path, headers={"Authorization": "Bearer " + tok})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


body = json.dumps({"metrics": ["M-C09"], "dimensions": ["agent"],
                   "range": {"from": "2026-10-01", "to": "2027-01-01"}}).encode()
for user in spec["probe"]:
    tok = token(user)
    req = urllib.request.Request(spec["svc_base"] + "/v1/query", data=body, method="POST",
                                 headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            j = json.load(r)
            agents = sorted({row["agent"] for row in j["rows"]})
            print(f"{user}|{r.status}|{len(agents)}|{','.join(agents[:3])}|{j['meta']['row_scope']}")
    except urllib.error.HTTPError as e:
        print(f"{user}|{e.code}|{json.load(e).get('error')}")
    status, j = get("/v1/reports", tok)
    ids = ",".join(x["id"] for x in j.get("reports", [])) if status == 200 else f"{status}:{j.get('error')}"
    status, j = get("/v1/reports/R-21", tok)
    print(f"{user}|reports|{ids}|R-21:{status}" + ("" if status == 200 else f":{j.get('error')}"))


for user in spec.get("admin_probe", []):
    tok = token(user)
    for where, base in (("direct", spec["admin_base"]), ("front", spec["front_base"])):
        req = urllib.request.Request(base + "/v1/admin/status", headers={"Authorization": "Bearer " + tok})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                j = json.load(r)
                print(f"{user}|admin|{where}|{r.status}|{len(j['sources'])}|alerts:{str(j['alerts']['available']).lower()}")
        except urllib.error.HTTPError as e:
            # A refusal by HAProxy itself (503 while the backend is down) is HTML, not the API's JSON
            try:
                err = json.load(e).get("error")
            except ValueError:
                err = "not-json"
            print(f"{user}|admin|{where}|{e.code}|{err}")
