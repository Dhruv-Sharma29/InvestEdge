# 07 — Deployment on Google Cloud (free e2-micro)

One small VM runs everything with Docker Compose: PostgreSQL, the app (engine,
API and UI in one image) and Caddy, which serves HTTPS with a free Let's
Encrypt certificate.

```
internet ──443──▶ Caddy ──▶ app:5055 (Node + C++ engine) ──▶ db:5432 (Postgres, not exposed)
```

**Free-tier limits change. Check them on [Google's free tier
page](https://docs.cloud.google.com/free) before you start.** When this was
written, the always-free allowance was one e2-micro VM in `us-west1`,
`us-central1` or `us-east1`, with a 30 GB *standard* persistent disk. A
different region, machine type or disk type is billed.

## 1. Create the VM

You need a Google Cloud account with billing enabled (the free tier still asks
for a card). Set a budget alert first: **Billing → Budgets & alerts → Create
budget**, for example $1 with email alerts.

In the console (**Compute Engine → VM instances → Create instance**):

| Setting | Value |
|---|---|
| Region | `us-central1` (or `us-west1` / `us-east1`) |
| Machine type | `e2-micro` |
| Boot disk | Debian 12, **Standard persistent disk**, 30 GB. The default is "Balanced", which is not free. |
| Firewall | Tick **Allow HTTP traffic** and **Allow HTTPS traffic** |

Or, with the `gcloud` CLI:

```bash
gcloud compute instances create investedge --zone=us-central1-a --machine-type=e2-micro --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=30GB --boot-disk-type=pd-standard --tags=http-server,https-server
```

```bash
gcloud compute firewall-rules create allow-web --allow=tcp:80,tcp:443,udp:443 --target-tags=http-server,https-server
```

(The second command fails harmlessly if the rule already exists.)

Note the VM's **external IP** from the instance list.

## 2. Point a domain at it

Let's Encrypt needs a domain name. A free subdomain works:

1. Sign in at [duckdns.org](https://www.duckdns.org), add a subdomain such as
   `investedge-yourname`, and set its IP to the VM's external IP.
2. The VM's external IP can change if the VM is stopped. The cron job in step 5
   keeps DuckDNS up to date.

If you own a domain, add an `A` record pointing to the VM's IP instead.

## 3. Prepare the VM

```bash
gcloud compute ssh investedge --zone=us-central1-a
```

On the VM:

```bash
# 1 GB of swap: the first image build needs more memory than the VM has
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Security updates install themselves
sudo apt-get update && sudo apt-get install -y unattended-upgrades git
```

Install Docker from Docker's own repository (the commands follow
[docs.docker.com/engine/install/debian](https://docs.docker.com/engine/install/debian/);
check there if they fail):

```bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Log out and SSH back in so the `docker` group applies.

## 4. Configure and start

```bash
git clone https://github.com/Dhruv-Sharma29/InvestEdge.git
cd InvestEdge
cp .env.production.example .env
chmod 600 .env
nano .env
```

In `.env`, set `DOMAIN` (for example `investedge-yourname.duckdns.org`) and
`POSTGRES_PASSWORD` (generate one with `openssl rand -hex 24`). The Twelve
Data key is optional; without it the app uses simulated prices and says so.
NewsAPI's free plan only answers requests from localhost, so news stays empty
in production even with a key.

**Email (optional).** The email-confirmation and password-reset links need an
SMTP server. Set `SMTP_URL` and `MAIL_FROM` in `.env`; the links point at
`https://DOMAIN`, which `compose.prod.yml` passes as `APP_URL`. Any provider
works. With a personal Gmail account: turn on 2-Step Verification, create an
app password under **Google Account → Security → App passwords**, and set
`SMTP_URL=smtps://you%40gmail.com:APPPASSWORD@smtp.gmail.com:465` (the `@` in the
address written as `%40`) and `MAIL_FROM=InvestEdge <you@gmail.com>`. Without
`SMTP_URL` the app still runs: "Forgot your password?" answers that email isn't
set up, and `/api/v1/health` shows `"mail": "off"`.

```bash
docker compose -f compose.prod.yml up -d --build
```

The first build compiles the engine, runs its tests, builds the UI and
installs Chromium for the one-click report PDF. On an e2-micro this takes
several minutes. Chromium is most of the image: about 1.4 GB in all, against
about 360 MB without it (measured on arm64). To leave it out, delete the
`apt-get install … chromium` line from the `Dockerfile`; the Download PDF
button then answers 503 and the browser's Save as PDF still works. Then:

```bash
docker compose -f compose.prod.yml ps
docker compose -f compose.prod.yml logs -f caddy app
```

When Caddy logs that it obtained a certificate, open `https://<your domain>`.
The containers restart on their own after a crash or a VM reboot.

## 5. Scheduled jobs

```bash
crontab -e
```

```
# Nightly database backup at 03:15 UTC: 14 days on the VM, and a copy in the bucket (step 6)
15 3 * * * BACKUP_BUCKET=gs://YOUR-BUCKET $HOME/InvestEdge/deploy/backup.sh   # logs to backups/backup.log
# Keep DuckDNS pointed at this VM (replace NAME and TOKEN; keep the token private)
*/5 * * * * curl -fsS "https://www.duckdns.org/update?domains=NAME&token=TOKEN&ip=" > /dev/null
```

Leave out `BACKUP_BUCKET=…` until step 6 is done; the dumps then stay only on
the VM's disk, which covers mistakes but not losing the VM.

## 6. Backups off the VM

Each dump is also copied to a Cloud Storage bucket, so a lost VM or disk
doesn't take the backups with it. The VM's own service account does the
copying, so no key file sits on the server. Cloud Storage's free tier, when
this was written, was 5 GB-months of Standard storage in `us-west1`,
`us-central1` or `us-east1`; a gzipped dump of this app is far smaller.

From your computer (pick a globally unique bucket name):

```bash
gcloud storage buckets create gs://investedge-backups-yourname --location=us-central1 --default-storage-class=STANDARD --uniform-bucket-level-access --public-access-prevention
```

Delete copies after 30 days, so the bucket can't grow past the free tier:

```bash
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > lifecycle.json
gcloud storage buckets update gs://investedge-backups-yourname --lifecycle-file=lifecycle.json
```

Let the VM write to Cloud Storage. Its access scopes can only change while it
is stopped, and stopping it can change its external IP (the DuckDNS job puts
the name right within 5 minutes):

```bash
gcloud compute instances stop investedge --zone=us-central1-a
gcloud compute instances set-service-account investedge --zone=us-central1-a --scopes=default,storage-rw
gcloud compute instances start investedge --zone=us-central1-a
```

Scopes only open the door; the account also needs permission on the bucket.
Grant it the narrowest role that can add files, which can't overwrite or delete
them, so a compromised VM can't destroy the copies already taken:

```bash
gcloud storage buckets add-iam-policy-binding gs://investedge-backups-yourname --member="serviceAccount:$(gcloud compute instances describe investedge --zone=us-central1-a --format='value(serviceAccounts[0].email)')" --role=roles/storage.objectCreator
```

Then add `BACKUP_BUCKET=gs://investedge-backups-yourname` to the cron line in
step 5 and run the script once by hand on the VM:

```bash
BACKUP_BUCKET=gs://investedge-backups-yourname ~/InvestEdge/deploy/backup.sh; tail -n 2 ~/InvestEdge/backups/backup.log
gcloud storage ls gs://investedge-backups-yourname
```

The log ends with `uploaded …` on success. A failed upload logs `upload FAILED`
and keeps the local copy. `deploy/backup.test.sh` (run in CI) checks all of
this against stub `docker` and `gcloud` commands; the real bucket is checked
only by the commands above. These Cloud Storage commands follow Google's
documentation but have not been run against a real bucket from this repo
**[verify]**.

To fetch a copy to your computer, from the bucket or from the VM:

```bash
gcloud storage cp gs://investedge-backups-yourname/investedge-YYYYMMDD-HHMMSS.sql.gz .
gcloud compute scp investedge:~/InvestEdge/backups/investedge-YYYYMMDD-HHMMSS.sql.gz . --zone=us-central1-a
```

To restore a dump into an empty database:

```bash
gunzip -c backups/investedge-YYYYMMDD-HHMMSS.sql.gz | docker compose -f compose.prod.yml exec -T db psql -U investedge investedge
```

## Monitoring

- **Uptime.** Point a free uptime monitor (UptimeRobot, or a Google Cloud uptime check) at
  `https://<your domain>/api/v1/health`. It answers 503 when the database is unreachable or the
  engine binary is missing, so the monitor alerts. The body also shows uptime, memory, request and
  5xx counts since the last start, and how many market-data credits are left this minute.
- **Logs.** The app writes one JSON line per API request (method, path, status, milliseconds,
  user id, request id). A 500 response carries the same `requestId`, so a user's error report
  leads to its log line and stack trace:

  ```bash
  docker compose -f compose.prod.yml logs app | grep '"status":5'
  docker compose -f compose.prod.yml logs app | grep <requestId>
  ```

  Docker rotates the app and Caddy logs at 3 × 10 MB.
- **Rate limits.** Per client address or account, in memory (they reset on restart): sign-in 10
  failures per 15 minutes per address and email, sign-up 10 per hour, the public demo lab 20 a
  minute, the public Ask InvestEdge 2 a minute and 20 a day, the public report PDF 3 a minute; signed in,
  the lab 30 a minute, CSV import 30 a minute, Ask InvestEdge 50 a day and the report PDF 6 a minute per
  account. A limited request gets 429 with `Retry-After`.
- **Alerts.** The app checks every portfolio with alert rules each `ALERT_CHECK_MINUTES` (default
  60) and logs one `alerts checked` line with the portfolio and new-firing counts; a portfolio whose
  check fails logs `alert check failed` and the others still run. Run a single app instance: each
  instance would run the checks (events stay single, but the engine work repeats).

## Updating

```bash
cd ~/InvestEdge && git pull && docker compose -f compose.prod.yml up -d --build && docker image prune -f
```

Database migrations run automatically when the app starts.

## What runs where

| Container | Memory limit | Notes |
|---|---|---|
| `db` | 256 MB | Postgres tuned for a small machine (`shared_buffers=64MB`, 20 connections). Data in the `pgdata` volume. No published port. |
| `app` | 512 MB | Runs as the non-root `node` user. `NODE_ENV=production` makes the session cookie `Secure`, so sign-in only works over HTTPS. Node idles near 110 MB and peaks near 270 MB while Chromium renders a report PDF (measured in the container); renders run one at a time, and a second request meanwhile gets a 503 with `Retry-After`. `PDF_CHROME_PATH=/usr/bin/chromium` is set in the image. |
| `caddy` | 64 MB | Ports 80 and 443. Adds HSTS, a strict Content-Security-Policy and other security headers. Certificates in the `caddy_data` volume. |

Keep the `pgdata` and `caddy_data` volumes. `docker compose down` keeps them;
`docker compose down -v` deletes them, including every user account.
