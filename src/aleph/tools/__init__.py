"""Tools: the connecting functions the code calls (docs/ARCHITECTURE.md § 3).

The model is given no tools. Every step is called by code in a fixed order, so no model decides
whether to search, review or approve. Each tool checks its arguments, calls a function that
already exists (aleph.retrieval, aleph.review) and returns what its caller keeps.
TOOLS holds each tool's row of the § 3 table; tests/test_tools.py keeps the two the same.
"""

from dataclasses import dataclass
from typing import Callable

from aleph.tools.human_review import ReviewRefused, record_human_review, undo_human_review
from aleph.tools.reference import search_reference_questions


@dataclass(frozen=True)
class Tool:
    name: str
    signature: str
    side_effect: str  # "읽기" or "쓰기"
    run: Callable

    @property
    def description(self) -> str:
        """The sentence that says when to use it, the same as in the § 3 table."""
        return self.run.__doc__.strip()


TOOLS = (
    Tool("search_reference_questions",
         "(GenerationRequest, SolutionIdea) -> {index, references: [QuestionChunk], skipped}",
         "읽기", search_reference_questions),
    Tool("record_human_review", "(Question(CANDIDATE), HumanDecision) -> ReviewResult",
         "쓰기", record_human_review),
    Tool("undo_human_review", "(Question(CANDIDATE)) -> ReviewResult", "쓰기", undo_human_review),
)

__all__ = ["TOOLS", "ReviewRefused", "Tool", "record_human_review", "search_reference_questions",
           "undo_human_review"]
