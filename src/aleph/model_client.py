"""Send one stateless model call; prompts and validation stay in generation.py."""

import os
from pathlib import Path

_SETTINGS = {"OPENAI_API_KEY", "OPENAI_MODEL", "OPENAI_REASONING_EFFORT", "ALEPH_EXAM_JSONL",
             "ALEPH_RAG_QUESTION_INDEX", "ALEPH_RAG_SOLUTION_INDEX"}
_MAX_OUTPUT_TOKENS = 24000


def load_settings(path: Path) -> None:
    """Copy only the named settings into the environment; never log their values."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        name, separator, value = line.strip().partition("=")
        name = name.strip()
        value = value.strip().strip("\"'")
        if separator and value and name in _SETTINGS and not os.environ.get(name):
            os.environ[name] = value


def openai_complete(model: str, *, reasoning_effort: str | None = None, client=None):
    """Return a Complete function; a truncated reply fails validation and is retried."""
    if not isinstance(model, str) or not model.strip():
        raise ValueError("model is required")
    if client is None:
        from openai import OpenAI

        client = OpenAI(timeout=900, max_retries=1)
    options = {"reasoning": {"effort": reasoning_effort}} if reasoning_effort else {}

    def complete(system: str, user: str, images: list | None = None) -> str:
        """images are PNG data URLs; the model sees them after the JSON text."""
        content = user
        if images:
            content = [{"role": "user", "content": [
                {"type": "input_text", "text": user},
                *({"type": "input_image", "image_url": image, "detail": "high"} for image in images),
            ]}]
        response = client.responses.create(
            model=model, instructions=system, input=content,
            max_output_tokens=_MAX_OUTPUT_TOKENS, store=False, **options,
        )
        if response.status == "incomplete":
            return ""
        if response.status != "completed":
            raise RuntimeError(f"model call ended with status {response.status}")
        return response.output_text

    return complete


def openai_embed(model: str, dim: int, *, client=None):
    """Return an Embed function: texts -> vectors of length dim, in the same order (RAG)."""
    if client is None:
        from openai import OpenAI

        client = OpenAI(timeout=120, max_retries=2)

    def embed(texts: list) -> list:
        response = client.embeddings.create(model=model, input=list(texts), dimensions=dim)
        return [item.embedding for item in sorted(response.data, key=lambda item: item.index)]

    return embed
