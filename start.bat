@echo off
echo Starting Sales Agent A2UI Full-Stack...

:: Start the FastAPI Agent Backend
start "A2A Server Backend" cmd /c "python -m src.server.main"

:: Start the Vite+Lit Frontend
start "A2UI Web Frontend" cmd /c "cd frontend && npm run dev"

echo Both backend and frontend have been started in new windows.
echo - Backend is running on http://localhost:10002
echo - Frontend is running on http://localhost:5173
pause
