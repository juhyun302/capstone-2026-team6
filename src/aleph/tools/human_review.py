"""Write tools: a person's decision on a candidate, the only way to APPROVED (AC7).

The pipeline never imports this module: no model output reaches these functions. The caller
builds the decision from what a person entered on the result screen.
"""

from aleph.review import human_review_result

VERDICTS = ("USE", "REVISE", "HOLD", "REJECT")
HUMAN_REVIEWERS = ("SELF", "PEER")


class ReviewRefused(ValueError):
    """The decision was not recorded; code says why (NOT_HUMAN, WRONG_CANDIDATE, ...)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def _ai_review(candidate: dict) -> dict:
    ai_review = candidate.get("ai_review_result")
    if not ai_review:
        raise ReviewRefused("NOT_REVIEWED", "검토를 마치지 않은 후보는 판정할 수 없습니다.")
    return ai_review


def record_human_review(candidate: dict, decision: dict) -> dict:
    """사람이 결과 화면에서 고른 판정과 이유를 그 후보에 기록한다. 사람의 USE만 APPROVED가 되고, 결함이나 교육과정 이탈이 표시된 후보는 USE로 기록하지 않는다."""
    if decision.get("reviewer_type") not in HUMAN_REVIEWERS:
        raise ReviewRefused("NOT_HUMAN", "사람의 판정만 기록합니다.")
    if decision.get("candidate_id") != candidate.get("id"):
        raise ReviewRefused("WRONG_CANDIDATE", "판정한 후보와 기록할 후보가 다릅니다.")
    verdict, reason = decision.get("verdict"), decision.get("reason")
    if verdict not in VERDICTS or not isinstance(reason, str) or not reason.strip():
        raise ReviewRefused("BAD_DECISION", "판정과 이유를 넣어 주세요.")
    ai_review = _ai_review(candidate)
    if verdict == "USE" and (ai_review["validity_issue"] or ai_review["curriculum_issue"]):
        raise ReviewRefused("FLAGGED", "결함이나 교육과정 이탈이 표시된 후보는 사용 승인할 수 없습니다.")
    candidate["review_result"] = human_review_result(
        ai_review, verdict=verdict, reason=reason, reviewer_type=decision["reviewer_type"])
    return candidate["review_result"]


def undo_human_review(candidate: dict) -> dict:
    """사람의 판정을 취소하고 그 후보를 AI의 잠정 판정(PROVISIONAL)으로 되돌린다."""
    candidate["review_result"] = _ai_review(candidate)
    return candidate["review_result"]
