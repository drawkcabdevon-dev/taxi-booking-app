# Waymaker taxi booking — one Cloud Run service serving site + API.
# Build from the repository root: docker build -t waymaker-taxi-backend .
#
# Stage 1 builds the frontend with a root asset base and a same-origin API
# base; stage 2 runs FastAPI, which serves frontend/dist alongside /api/*
# (same pattern as Don's Rental). The agent package is copied in because
# backend/main.py loads agent/main.py in-process for /api/chat.

FROM node:20-slim AS frontend-builder
ARG VITE_BASE=/
ARG VITE_API_BASE=/api
ENV VITE_BASE=${VITE_BASE}
ENV VITE_API_BASE=${VITE_API_BASE}
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./backend/
COPY agent/ ./agent/
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

WORKDIR /app/backend

# Cloud Run sets PORT; default to 8080 for local runs.
ENV PORT=8080
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT}"]
