"""Read tool: past exam questions as examples for design and drafting."""

from aleph import retrieval


def search_reference_questions(request: dict, solution_idea: dict, *, index: retrieval.Index,
                               embed: retrieval.Embed, config: dict | None = None) -> dict:
    """같은 과목 기출 가운데 원문 문제와 풀이 아이디어에 가까운 문항을 min_score 이상인 것만 top_k개까지 찾는다. 설계와 후보 생성에 예시로만 넣는다."""
    config = config or retrieval.load_config()
    try:
        return retrieval.search(index, request, solution_idea, embed=embed, config=config)
    except Exception as exc:  # noqa: BLE001 - a failed search never stops generation
        return {"index": index.name, "references": [],
                "skipped": f"검색에 실패했습니다({type(exc).__name__})."}
