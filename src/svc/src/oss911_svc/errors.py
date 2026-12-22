"""The query API's errors (DD-99 · LD-04 10.1): each its own code, because "no data" is always zero in a number and
can come from different causes the user cannot tell apart. A response is either a result or one of these -- never
an empty result standing in for a refusal."""

from __future__ import annotations


class ApiError(Exception):
    status = 400
    code = "request_invalid"

    def __init__(self, message: str, **detail):
        super().__init__(message)
        self.message = message
        self.detail = detail

    def body(self) -> dict:
        return {"error": self.code, "message": self.message, **({"detail": self.detail} if self.detail else {})}


def _error(name: str, status: int, code: str) -> type[ApiError]:
    return type(name, (ApiError,), {"status": status, "code": code})


RequestInvalid = _error("RequestInvalid", 400, "request_invalid")
Unauthenticated = _error("Unauthenticated", 401, "unauthenticated")
RoleMissing = _error("RoleMissing", 403, "role_missing")
RoleAmbiguous = _error("RoleAmbiguous", 403, "role_ambiguous")
TableNotPermitted = _error("TableNotPermitted", 403, "table_not_permitted")
FieldNotPermitted = _error("FieldNotPermitted", 403, "field_not_permitted")
DepartmentUnmapped = _error("DepartmentUnmapped", 403, "department_unmapped")
IdentityUnmapped = _error("IdentityUnmapped", 403, "identity_unmapped")
# Not visible to the role, unpublished, or no such report: one answer, so a refusal does not tell which reports exist
ReportNotPermitted = _error("ReportNotPermitted", 403, "report_not_permitted")
# Same rule for metrics: not readable by the role, not implemented, or no such metric -- one answer to anyone but an
# administrator, so the query API does not tell an ordinary user what else the registry holds
MetricNotPermitted = _error("MetricNotPermitted", 403, "metric_not_permitted")
MetricUnknown = _error("MetricUnknown", 404, "metric_unknown")
MetricVersionUnknown = _error("MetricVersionUnknown", 404, "metric_version_unknown")
MetricNotImplemented = _error("MetricNotImplemented", 404, "metric_not_implemented")
DimensionInvalid = _error("DimensionInvalid", 400, "dimension_invalid")
IncompatibleGrain = _error("IncompatibleGrain", 400, "incompatible_grain")
MetricVersionBoundary = _error("MetricVersionBoundary", 400, "metric_version_boundary")
ResultTooLarge = _error("ResultTooLarge", 400, "result_too_large")
Timeout = _error("Timeout", 504, "timeout")
AuditUnavailable = _error("AuditUnavailable", 500, "audit_unavailable")

ALL = [RequestInvalid, Unauthenticated, RoleMissing, RoleAmbiguous, TableNotPermitted, FieldNotPermitted,
       DepartmentUnmapped, IdentityUnmapped, ReportNotPermitted, MetricNotPermitted, MetricUnknown, MetricVersionUnknown, MetricNotImplemented, DimensionInvalid,
       IncompatibleGrain, MetricVersionBoundary, ResultTooLarge, Timeout, AuditUnavailable]

# ---- the administration API (oss911_svc.admin, LD-06) ----
AdminOnly = _error("AdminOnly", 403, "admin_only")                     # the consoles are for the admin role only
SourceUnknown = _error("SourceUnknown", 404, "source_unknown")
ParamInvalid = _error("ParamInvalid", 400, "param_invalid")             # refused by the contract rules (DD-88 item 14)
# The value shown to the person is no longer the value in the database: someone else changed it in between. Nothing
# is written; the console reloads and the person decides again on what is really there
ChangedMeanwhile = _error("ChangedMeanwhile", 409, "changed_meanwhile")

BatchUnknown = _error("BatchUnknown", 404, "batch_unknown")             # not a batch registered in quarantine (M-03)
ItemUnknown = _error("ItemUnknown", 404, "item_unknown")                # no such clarification item (M-03)
MemberUnknown = _error("MemberUnknown", 404, "member_unknown")          # not a member of the dimension now (M-10)
AgentUnknown = _error("AgentUnknown", 404, "agent_unknown")             # not an ICP agent now (M-10)
MarkUnknown = _error("MarkUnknown", 404, "mark_unknown")                # no such role mark of the agent (M-10)

ADMIN_ALL = [RequestInvalid, Unauthenticated, RoleMissing, RoleAmbiguous, AdminOnly, SourceUnknown, ParamInvalid,
             ChangedMeanwhile, BatchUnknown, ItemUnknown, MemberUnknown, AgentUnknown, MarkUnknown,
             AuditUnavailable]
