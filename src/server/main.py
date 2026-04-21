"""
src/server/main.py — FastAPI A2A-compatible server for the Sales Agent.

This replaces the old Streamlit ui/app.py. The browser A2UI renderer connects
to this server via HTTP/SSE using the A2A JSON-RPC protocol.

Run with:
    python -m src.server.main
  or:
    uvicorn src.server.main:app --host 0.0.0.0 --port 10002 --reload

The Lit frontend (frontend/) connects to this server on port 10002.
"""

import asyncio
import json
import os
import sys
import uuid
import logging
from typing import AsyncIterator

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

#  Path setup 
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from dotenv import load_dotenv
load_dotenv(os.path.join(ROOT, "Sales_Agent_A2UI", ".env"))
# also try local .env
load_dotenv(os.path.join(os.path.dirname(ROOT), ".env"))
load_dotenv()

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types as genai_types

# resolve import from project root
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "Sales_Agent_A2UI"))

from src.agents.workflow import create_sales_agent

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

#  ADK setup 
APP_NAME = "sales_agent"
_session_service = InMemorySessionService()
_runner = Runner(
    app_name=APP_NAME,
    agent=create_sales_agent(),
    session_service=_session_service,
)

#  FastAPI app 
app = FastAPI(title="Sales Agent A2A Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

#  Agent card (A2A discovery) 
AGENT_CARD = {
    "name": "Sales Assistant",
    "description": "A conversational sales assistant for personal-care & beauty products.",
    "url": "http://localhost:10002",
    "version": "1.0.0",
    "capabilities": {"streaming": True},
    "skills": [
        {
            "id": "product_search",
            "name": "Product Search",
            "description": "Find beauty and personal care products from the catalog.",
            "tags": ["shopping", "beauty", "personal care"],
            "examples": ["I want a shampoo under ₹300", "Show me hand wash options"],
        }
    ],
}


@app.api_route("/.well-known/agent-card.json", methods=["GET", "HEAD"])
async def agent_card():
    return JSONResponse(AGENT_CARD)


#  Session management 

async def _ensure_session(session_id: str, user_id: str = "user"):
    session = await _session_service.get_session(
        app_name=APP_NAME, user_id=user_id, session_id=session_id
    )
    if session is None:
        session = await _session_service.create_session(
            app_name=APP_NAME, user_id=user_id, session_id=session_id
        )
    return session


#  Streaming run helper 

async def _run_agent_stream(
    user_text: str, session_id: str, user_id: str = "user"
) -> AsyncIterator[str]:
    """
    Run the ADK agent and yield A2A-compatible SSE events.

    Each event is a JSON object:
      {"type": "text",   "content": "<partial text>"}
      {"type": "a2ui",   "content": "<A2UI JSON string>"}
      {"type": "done",   "content": ""}
      {"type": "error",  "content": "<error message>"}
    """
    await _ensure_session(session_id, user_id)

    message = genai_types.Content(
        role="user",
        parts=[genai_types.Part(text=user_text)],
    )

    full_text = ""
    try:
        async for event in _runner.run_async(
            session_id=session_id,
            user_id=user_id,
            new_message=message,
        ):
            if event.content and event.content.parts:
                for part in event.content.parts:
                    if part.text:
                        full_text += part.text
                        # Stream incremental text tokens
                        data = json.dumps({"type": "text", "content": part.text})
                        yield f"data: {data}\n\n"

        # After streaming is done, check if the full response contains A2UI JSON
        # The a2ui-agent-sdk wraps A2UI JSON in <a2ui>...</a2ui> tags
        import re
        a2ui_pattern = re.compile(r"<a2ui>(.*?)</a2ui>", re.DOTALL)
        a2ui_match = a2ui_pattern.search(full_text)

        if a2ui_match:
            a2ui_json_str = a2ui_match.group(1).strip()
            data = json.dumps({"type": "a2ui", "content": a2ui_json_str})
            yield f"data: {data}\n\n"

        yield f"data: {json.dumps({'type': 'done', 'content': ''})}\n\n"

    except Exception as e:
        logger.error(f"Agent error: {e}", exc_info=True)
        data = json.dumps({"type": "error", "content": str(e)})
        yield f"data: {data}\n\n"


#  A2A message/send endpoint 

@app.post("/")
async def handle_message(request: Request):
    """
    A2A JSON-RPC endpoint.

    Supports both streaming (SSE) and non-streaming responses.
    The frontend sends:
      {"jsonrpc":"2.0","method":"message/send","params":{"message":{...}},"id":1}
    """
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON"}, status_code=400)

    method = body.get("method", "")
    if method not in ("message/send", "message/stream"):
        return JSONResponse({"error": f"Unknown method: {method}"}, status_code=400)

    params = body.get("params", {})
    message = params.get("message", {})
    parts = message.get("parts", [])
    user_text = ""
    for p in parts:
        if isinstance(p, dict) and "text" in p:
            user_text += p["text"]
        elif isinstance(p, str):
            user_text += p

    session_id = params.get("sessionId") or message.get("contextId") or str(uuid.uuid4())
    user_id = params.get("userId", "user")

    # Always stream SSE
    return StreamingResponse(
        _run_agent_stream(user_text, session_id, user_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


#  Non-streaming convenience endpoint 

@app.post("/chat")
async def chat(request: Request):
    """Simple non-streaming JSON endpoint for quick testing."""
    body = await request.json()
    user_text = body.get("message", "")
    session_id = body.get("sessionId", "default")

    await _ensure_session(session_id)

    message = genai_types.Content(
        role="user",
        parts=[genai_types.Part(text=user_text)],
    )

    full_text = ""
    async for event in _runner.run_async(
        session_id=session_id,
        user_id="user",
        new_message=message,
    ):
        if event.content and event.content.parts:
            for part in event.content.parts:
                if part.text:
                    full_text += part.text

    return JSONResponse({"response": full_text})


#  Entry point 

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "10002"))
    print(f"\n Sales Agent A2A Server starting on http://localhost:{port}")
    print(f" Agent card: http://localhost:{port}/.well-known/agent-card.json")
    print(f" Chat API:   http://localhost:{port}/chat")
    print(f" Open the frontend at http://localhost:5173 (run npm run dev in frontend/)\n")

    uvicorn.run(
        "src.server.main:app",
        host="0.0.0.0",
        port=port,
        reload=True,
        reload_dirs=[os.path.join(ROOT, "Sales_Agent_A2UI", "src")],
    )
