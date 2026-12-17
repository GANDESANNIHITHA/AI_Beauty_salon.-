"""Google Gemini as the receptionist's conversation engine.

Set GEMINI_API_KEY in .env to turn it on (get a key at https://aistudio.google.com).
GEMINI_MODEL picks the model (default gemini-3.8-flash). Without a key the
receptionist uses its built-in rules, so the project always runs.

Gemini never touches the calendar directly: it asks for the salon's tools
(find open times, book, verify and change a booking, send to the team) and
backend/ai_receptionist.py runs them with the same rules as the website.

REST API: POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
with function calling. Each model turn is kept in the history exactly as
returned (including any thought signatures), as the API expects.
"""

import os

import requests

API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-3.8-flash"
MAX_TOOL_ROUNDS = 6


class GeminiError(Exception):
    pass


def enabled():
    return bool(os.environ.get("GEMINI_API_KEY", "").strip())


def model():
    return os.environ.get("GEMINI_MODEL", "").strip() or DEFAULT_MODEL


def _generate(contents, system, tools):
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": contents,
        "tools": [{"functionDeclarations": tools}],
        "generationConfig": {"temperature": 0.4, "maxOutputTokens": 400},
    }
    try:
        res = requests.post(API.format(model=model()), json=body, timeout=30,
                            headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"].strip()})
    except requests.RequestException as e:
        raise GeminiError(f"network error: {e}") from e
    if not res.ok:
        try:
            msg = res.json().get("error", {}).get("message")
        except ValueError:
            msg = None
        raise GeminiError(f"HTTP {res.status_code}: {msg or res.reason}")
    data = res.json()
    candidates = data.get("candidates") or []
    if not candidates or not candidates[0].get("content"):
        reason = (candidates[0].get("finishReason") if candidates else None) or data.get("promptFeedback", {}).get("blockReason")
        raise GeminiError(f"empty response ({reason or 'no candidates'})")
    content = candidates[0]["content"]
    content.setdefault("role", "model")
    content.setdefault("parts", [])
    return content


def run_turn(history, user_text, system, tools, run_tool):
    """Send the customer's words, run any tools Gemini asks for, and return its reply.

    `history` is the conversation so far (Gemini `contents`); it is updated in
    place only when the whole turn succeeds, so a failed turn can fall back
    cleanly to the built-in rules.
    """
    contents = list(history) + [{"role": "user", "parts": [{"text": user_text}]}]
    said = []  # text the model speaks, including any it says alongside a tool call
    for _ in range(MAX_TOOL_ROUNDS):
        content = _generate(contents, system, tools)
        contents.append(content)  # unchanged, so thought signatures are preserved
        text = "".join(p.get("text", "") for p in content["parts"] if not p.get("thought")).strip()
        if text:
            said.append(text)
        calls = [p["functionCall"] for p in content["parts"] if "functionCall" in p]
        if not calls:
            history[:] = contents
            return " ".join(said)
        responses = []
        for call in calls:
            result = run_tool(call.get("name"), call.get("args") or {})
            fr = {"name": call.get("name"), "response": result if isinstance(result, dict) else {"result": result}}
            if call.get("id"):
                fr["id"] = call["id"]
            responses.append({"functionResponse": fr})
        contents.append({"role": "user", "parts": responses})
    raise GeminiError("too many tool calls in one turn")
