# Image Processing API

Docker-first TypeScript API for uploading, transforming, and storing images in S3-compatible object storage (MinIO). Built with Hono, Postgres, Redis, Sharp, JWT/TOTP auth, and a full local observability stack.

## Features

- Registration, email verification, password reset
- JWT access/refresh tokens with rotation and reuse detection
- Optional TOTP two-factor authentication
- Image upload, download, preview, and transforms (Sharp)
- MinIO object storage via the AWS S3 SDK
- Rate limiting, CORS allowlists, structured errors
- Traefik reverse proxy with upload size limits
- Prometheus, Loki, and Grafana for local observability

## Quick start

```bash
cp .env.example .env
docker compose up --build
```

| Service | URL |
|---|---|
| API (via Traefik) | http://localhost |
| Grafana | http://localhost:3001 (`admin` / `admin`) |
| Mailhog | http://localhost:8025 |
| MinIO console | http://localhost:9001 (`minioadmin` / `minioadmin`) |
| Prometheus | http://localhost:9090 |

Migrations run once via the `migrate` Compose service before the API starts.

### Local API development

```bash
cp .env.example .env
# Point DATABASE_URL / REDIS_URL / S3_ENDPOINT at localhost ports
docker compose up -d postgres redis minio mailhog
npm install
npm run db:migrate
npm run dev
```

## API usage

Contract: [docs/openapi.yaml](docs/openapi.yaml) · Postman: [docs/postman_collection.json](docs/postman_collection.json)

```bash
# Register
curl -s http://localhost/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"password123"}'

# Verify email (link also arrives in Mailhog)
# GET http://localhost/api/v1/users/verify-email?token=...

# Login
TOKEN=$(curl -s http://localhost/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"password123"}' | jq -r .accessToken)

# Upload
curl -s http://localhost/api/v1/images -H "authorization: Bearer $TOKEN" -F file=@photo.jpg

# List (paginated)
curl -s 'http://localhost/api/v1/images?limit=20' -H "authorization: Bearer $TOKEN"
```

Email verification is required before login and before using image routes.

## Stack

| Layer | Tech |
|---|---|
| HTTP | Hono + Zod |
| DB | PostgreSQL + Drizzle |
| Cache | Redis |
| Objects | MinIO (S3 API) |
| Images | Sharp |
| Auth | jose (JWT) + otplib (TOTP) |
| Email | nodemailer / Mailhog |
| Edge | Traefik |
| Obs | Prometheus, Loki, Grafana |

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Hot-reload API |
| `npm run build` | Compile TypeScript |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc` for app + tests |
| `npm test` | Vitest unit tests |
| `npm run db:migrate` | Apply Drizzle migrations |

## License

MIT — see [LICENSE](LICENSE).
