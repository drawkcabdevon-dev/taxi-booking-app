#!/usr/bin/env bash
# Deploy the Waymaker taxi booking site + API to Cloud Run (one service).
# Usage: GCP_PROJECT=<project-id> ./deploy-cloudrun.sh
# Requires: gcloud authenticated with a project that has Cloud Run enabled.
#
# The image built from the root Dockerfile contains the frontend build,
# the FastAPI backend and the ADK agent package; FastAPI serves the site
# from frontend/dist alongside /api/* (same pattern as Don's Rental).
#
# This script does NOT create Sheets/Calendar resources or map the custom
# domain. Set SPREADSHEET_ID, GOOGLE_SHEETS_CREDENTIALS, ADMIN_KEY and
# GOOGLE_API_KEY (live ADK) via Secret Manager / Cloud Run env vars, then
# map the chosen subdomain once, e.g.:
#   gcloud run domain-mappings create --service waymaker-taxi-backend \
#     --domain <subdomain>.onlineverywhere.com --region europe-west1
set -euo pipefail

PROJECT="${GCP_PROJECT:-}"
REGION="${REGION:-europe-west1}"
SERVICE="${SERVICE:-waymaker-taxi-backend}"
IMAGE="gcr.io/${PROJECT}/waymaker-taxi-backend:latest"

if [ -z "$PROJECT" ]; then
  echo "Set GCP_PROJECT first: GCP_PROJECT=<project-id> ./deploy-cloudrun.sh" >&2
  exit 1
fi

echo "Building image ${IMAGE} (frontend + backend + agent)..."
gcloud builds submit --project "$PROJECT" --tag "$IMAGE" .

echo "Deploying ${SERVICE} to Cloud Run (${REGION})..."
gcloud run deploy "$SERVICE" \
  --project "$PROJECT" \
  --image "$IMAGE" \
  --region "$REGION" \
  --platform managed \
  --allow-unauthenticated \
  --memory 512Mi \
  --timeout 300 \
  --concurrency 80 \
  --update-env-vars "OWNER_EMAIL=waymakertaxiservices@gmail.com"

echo "Done. Verify the service URL serves the site and /api/health, then"
echo "map the chosen subdomain (see header) and run a test booking request."
echo "Booking requests return 503 until SPREADSHEET_ID and"
echo "GOOGLE_SHEETS_CREDENTIALS are set on the service."
