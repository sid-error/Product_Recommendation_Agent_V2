# Sales Agent A2UI

An intelligent, conversational Sales Assistant built natively using the `google.adk` Python SDK, modernized with the **A2UI (Agent-to-UI) protocol**. The application securely interfaces with local `Pandas` catalog datasets, rendering rich, deterministic web interfaces dynamically through standard JSON-RPC.

## System Architecture

1. **Standalone Conversational LLM**: The core logic is powered by a `Gemini 2.5 Pro` Agent deployed inside a FastAPI A2A (Agent-to-Agent) interface.
2. **Dynamic Taxonomy Extraction**: A fuzzy-search text extrapolation engine that tokenizes broad user sentences directly against catalog datasets.
3. **A2UI Rendering Framework**: The agent streams descriptive A2UI JSON layouts to a robust Lit-based Vite Frontend, instantly generating native custom web components.

## Setup & Installation

### 1. Install Backend Dependencies
Navigate into the application root and activate a virtual environment, then install Python requirements:
```bash
python -m venv venv
.\venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Install Frontend Dependencies
Navigate into the frontend folder and run the `npm` install command:
```bash
cd frontend
npm install
cd ..
```

### 3. Configure Environment Variables
Rename `.env.example` to `.env` and fill it with your real credentials:
```env
GEMINI_API_KEY=your_actual_api_key_here
```

## Running the Application

The easiest tracking way to boot the full application on Windows is to double-click the `start.bat` script located in the root context.

Manual startup requires firing both environments:
**Terminal 1 (Backend Agent):**
```bash
python -m src.server.main
```

**Terminal 2 (Frontend UI):**
```bash
cd frontend
npm run dev
```

The graphical client interface resolves at `http://localhost:5173`.
