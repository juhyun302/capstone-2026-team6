"""Find past exam questions close to the source, as examples for design and drafting (RAG).

The team's reviewed exam questions come from a publisher's question book: the team may read them
and send them to the model, but not publish them. So the source file and both indexes stay
outside the repository, and results keep only the exam a question came from and a score. The
book's own question id stays out too: results reach the screen and traces are committed to a
public repository, and the ids would show how the book is laid out.
Every parameter is read from config/rag.yaml (docs/ARCHITECTURE.md § 4).
"""

from collections import Counter
import copy
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
from typing import Callable

import yaml

ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "config/rag.yaml"
SCHEMA = "aleph.rag_index.v1"

Embed = Callable[[list], list]


class IndexBuildError(ValueError):
    """The source or the index breaks a rule a person has to settle (config/rag.yaml)."""


def load_config(path: Path = CONFIG_PATH) -> dict:
    """The settings; the rules under constraints are enforced in code and cannot be turned off."""
    config = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    off = [name for name, value in config["constraints"].items() if value is not True]
    if off:
        raise ValueError(f"constraints는 끌 수 없습니다: {', '.join(off)}")
    if set(config["source"]["include"]) & set(config["source"]["exclude"]):
        raise ValueError("source.include와 source.exclude에 같은 출처가 있습니다.")
    return config


def source_kind(source: str, config: dict) -> str | None:
    """Which body set the exam, from the form of its source string; None if no rule fits."""
    for rule in config["source"]["kinds"]:
        if re.search(rule["pattern"], source):
            return rule["kind"]
    return None


def outside_repository(path) -> Path:
    path = Path(path).resolve()
    if path.is_relative_to(ROOT):
        raise IndexBuildError("색인과 원본 자료는 저장소 밖에 둡니다(config/rag.yaml index_not_in_repo).")
    return path


def index_path(name: str, config: dict, env=os.environ) -> Path:
    variable = config["indexes"][name]["path_env"]
    if not env.get(variable):
        raise IndexBuildError(f"{variable}에 {name} 색인 파일의 경로를 넣어 주세요.")
    return outside_repository(env[variable])


def _items(rows: list, config: dict) -> list:
    """The questions an index may hold: every source classified, private ones left out."""
    keys, include = config["source"]["fields"], set(config["source"]["include"])
    unknown, items = set(), []
    for row in rows:
        kind = source_kind(row[keys["source"]], config)
        if kind is None:
            unknown.add(row[keys["source"]])
            continue
        if kind not in include:
            continue
        items.append({"id": row[keys["id"]], "source": row[keys["source"]], "kind": kind,
                      "subject": row[keys["subject"]], "unit": row[keys["unit"]],
                      "statement": row[keys["statement"]], "choices": list(row[keys["choices"]] or []),
                      "solution": row[keys["solution"]]})
    if unknown:
        raise IndexBuildError(f"분류 규칙에 맞지 않는 출처가 있습니다: {sorted(unknown)[:5]}")
    if len({item["id"] for item in items}) != len(items):
        raise IndexBuildError("문항 id가 겹칩니다.")
    return items


def chunk_text(item: dict, fields: list, max_chars: int) -> str:
    """One question is one chunk: what the index embeds for it."""
    parts = [item["statement"]]
    if "choices" in fields and item.get("choices"):
        parts.append("선택지: " + " / ".join(item["choices"]))
    if "solution" in fields:
        parts.append("해설: " + item["solution"])
    return "\n".join(parts)[:max_chars]


def _unit(vector) -> list:
    norm = math.sqrt(sum(x * x for x in vector))
    if not norm:
        raise ValueError("길이가 0인 임베딩입니다.")
    return [x / norm for x in vector]


def check_index(index: dict, config: dict) -> None:
    """What an index file may hold, checked when it is built and again when it is loaded."""
    spec = config["indexes"].get(index.get("index"))
    if index.get("schema") != SCHEMA or spec is None:
        raise IndexBuildError("aleph 색인 파일이 아닙니다.")
    if index["fields"] != spec["fields"]:
        raise IndexBuildError(f"{index['index']} 색인의 필드가 설정과 다릅니다.")
    exclude = set(config["source"]["exclude"])
    if any(item["kind"] in exclude or source_kind(item["source"], config) in exclude
           for item in index["items"]):
        raise IndexBuildError("색인에 사설 문항이 있습니다.")
    if "solution" not in spec["fields"] and any("solution" in item for item in index["items"]):
        raise IndexBuildError(f"{index['index']} 색인에 해설이 있습니다. 해설은 해설 색인에만 넣습니다.")
    embedding = config["embedding"]
    if (index["model"], index["dim"]) != (embedding["model"], embedding["dim"]):
        raise IndexBuildError("색인의 임베딩 모델이나 차원이 설정과 다릅니다. 색인을 다시 만들어 주세요.")


def build_index(rows: list, name: str, config: dict, embed: Embed, *,
                source_sha256: str | None = None) -> dict:
    """Embed every question the index may hold; refuse when a rule above is broken."""
    fields = config["indexes"][name]["fields"]
    items = _items(rows, config)
    if "solution" not in fields:
        for item in items:
            del item["solution"]
    texts = [chunk_text(item, fields, config["chunking"]["max_chars"]) for item in items]
    batch, vectors = config["embedding"]["batch"], []
    for start in range(0, len(texts), batch):
        vectors += embed(texts[start:start + batch])
    dim = config["embedding"]["dim"]
    if len(vectors) != len(items) or any(len(vector) != dim for vector in vectors):
        raise IndexBuildError("임베딩 수나 차원이 맞지 않습니다.")
    for item, vector in zip(items, vectors):
        item["vector"] = [round(x, 6) for x in _unit(vector)]
    index = {"schema": SCHEMA, "index": name, "fields": fields,
             "model": config["embedding"]["model"], "dim": dim,
             "built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
             "source_sha256": source_sha256,
             "counts": dict(Counter(f"{item['kind']}/{item['subject']}" for item in items)),
             "items": items}
    check_index(index, config)
    return index


def save_index(index: dict, path) -> Path:
    path = outside_repository(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")
    return path


@dataclass(frozen=True)
class Index:
    """A loaded index: the questions without their vectors, and the unit vectors."""

    name: str
    items: tuple
    vectors: tuple


def load_index(path, config: dict) -> Index:
    index = json.loads(outside_repository(path).read_text(encoding="utf-8"))
    check_index(index, config)
    items = tuple({key: value for key, value in item.items() if key != "vector"}
                  for item in index["items"])
    return Index(index["index"], items, tuple(tuple(item["vector"]) for item in index["items"]))


def query_text(request: dict, solution_idea: dict, config: dict) -> str:
    parts = []
    for part in config["retrieval"]["query"]:
        if part == "source_problem":
            source = request["source_question"]["problem"]
            parts.append(source["text"] if isinstance(source, dict) else source)
        elif part == "solution_idea":
            parts += [solution_idea["concept"], *solution_idea["key_elements"],
                      solution_idea["mechanism"]]
        else:
            raise ValueError(f"알 수 없는 질의 항목입니다: {part}")
    return "\n".join(parts)


def search(index: Index, request: dict, solution_idea: dict, *, embed: Embed,
           config: dict) -> dict:
    """The top_k questions of the scope's subject scoring at least min_score.

    The subject is a filter, not a score: a question of another subject never comes back.
    "skipped" says why there are no references; the pipeline then goes on without examples.
    """
    found = {"index": index.name, "references": [], "skipped": None}
    scope = request.get("curriculum_scope")
    subjects = config["subjects"]
    if scope not in subjects:
        return {**found, "skipped": f"{scope} 범위에 대응하는 과목이 설정에 없습니다."}
    if subjects[scope] is None:
        return {**found, "skipped": f"{scope} 기출이 자료에 없습니다."}
    pool = [i for i, item in enumerate(index.items) if item["subject"] == subjects[scope]]
    if not pool:
        return {**found, "skipped": f"색인에 {subjects[scope]} 기출이 없습니다."}
    [vector] = embed([query_text(request, solution_idea, config)])
    query = _unit(vector)
    scored = sorted(((sum(a * b for a, b in zip(query, index.vectors[i])), index.items[i]["id"], i)
                     for i in pool), key=lambda s: (-s[0], s[1]))
    retrieval = config["retrieval"]
    references = [{**copy.deepcopy(index.items[i]), "score": round(score, 4)}
                  for score, _, i in scored[:retrieval["top_k"]] if score >= retrieval["min_score"]]
    if not references:
        return {**found, "skipped": f"점수가 {retrieval['min_score']} 이상인 기출이 없습니다."}
    return {**found, "references": references}


def for_model(references: list) -> list:
    """What the design and drafting prompts see of each reference: the text, not id or score."""
    shown = []
    for reference in references:
        item = {"source": reference["source"], "statement": reference["statement"]}
        if reference.get("choices"):
            item["choices"] = reference["choices"]
        if "solution" in reference:
            item["solution"] = reference["solution"]
        shown.append(item)
    return shown


def for_record(found: dict) -> dict:
    """What results and traces keep of a search: sources and scores, never the book's id or the text."""
    return {"index": found["index"], "skipped": found["skipped"],
            "items": [{"source": r["source"], "score": r["score"]} for r in found["references"]]}
