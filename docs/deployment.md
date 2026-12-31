# Deploying OPC UA Studio Web (alpha)

Reference deployment for Automation Engineers operating the alpha web image
`ghcr.io/kevin-rieck/ostudio-web:0.1.0-alpha.1` with Docker Compose and Caddy.
Use only in an isolated test environment. Read-Only Mode prevents Variable Node Writes and Method Calls, not network access. Restrict outbound destinations before connecting.

This is a **single-replica** service: one browser at a time holds the
controller lease for the live OPC UA Server connection. Run exactly one
`ostudio` service instance and do not load-balance across replicas.

## Layout

```text
compose.yaml                  Hardened two-service stack (ostudio + caddy)
Caddyfile                     TLS-terminating reverse proxy
.env                          OSTUDIO_PUBLIC_ORIGIN (you create this)
data/                         Writable by UID/GID 1000; Saved Connections
certs/                        Read-only PEM certificates and private keys
secrets/admin_password.txt    Readable only by UID/GID 1000
```

## Prerequisites

- Linux Docker Engine with the `docker compose` plugin. Download `compose.yaml` and `Caddyfile` from the same release into an empty directory.
- A DNS record pointing your host name (e.g. `studio.example.com`) at the host.
- Ports 80 and 443 available on the host. For isolated networks, configure the internal TLS issuer below before starting.

For private alpha access, ask the package owner for read permission and sign in to GHCR before pulling. Use a GitHub personal access token (classic) with `read:packages` at the password prompt. Do not put this token in `.env` or the admin password file.

```sh
docker login ghcr.io -u YOUR_GITHUB_USERNAME
docker compose version
```

## Configure

1. Create the directories and the admin password secret. The password must be
   at least 12 characters; the server reads the file once at startup.

   ```sh
   umask 077
   mkdir -p data certs secrets
   openssl rand -hex 32 > secrets/admin_password.txt
   chmod 400 secrets/admin_password.txt
   sudo chown 1000:1000 data certs secrets/admin_password.txt
   ```

2. Create `.env` next to `compose.yaml`:

   ```text
   OSTUDIO_PUBLIC_ORIGIN=https://studio.example.com
   ```

   Caddy binds to loopback by default. For access from a trusted network, set `STUDIO_BIND_IP` to the host's private IPv4 address and restrict inbound traffic with a firewall. Do not expose the alpha to the internet.

   The origin must be `https://` in production and must match the address
   browsers actually use; cookies and origin checks are bound to it.

3. Optional: drop PEM Client Certificates and unencrypted PEM private keys into
   `certs/` as separate files with `.pem`, `.crt`, or `.key` extensions.

## Start and verify

```sh
docker compose up -d
docker compose logs -f ostudio
```

The `ostudio` service publishes no ports; reach it through Caddy. The health
endpoints are unauthenticated and reveal no session details:

```sh
curl -fsS https://studio.example.com/health/live
curl -fsS https://studio.example.com/health/ready
```

Readiness confirms startup, configuration, and storage migration succeeded.
Sign in at `https://studio.example.com/` as `admin` with the generated password from `secrets/admin_password.txt`.

## TLS modes

- **Automatic HTTPS (default):** with a public host name and open ports
  80/443, Caddy attempts public ACME issuance. This does not work with the loopback binding. Use an internal issuer or existing certificates for the alpha.
- **Isolated plant network:** when the host name is only resolvable internally,
  make the site block use Caddy's internal issuer instead:

  ```caddyfile
  https://studio.plant.example.com {
      tls internal
      reverse_proxy ostudio:8080 {
          flush_interval -1
      }
  }
  ```

  Automation Engineers must then trust Caddy's root certificate, or provide
  your own certificate/key files in the `tls` directive.

## Plain docker run

The Compose stack only wraps a plain container; an equivalent single container
behind any TLS-terminating proxy:

```sh
docker run -d --name ostudio-web \
  --user 1000:1000 --read-only \
  --cap-drop ALL --security-opt no-new-privileges \
  -e NODE_ENV=production \
  -e OSTUDIO_PUBLIC_ORIGIN=https://studio.example.com \
  -p 127.0.0.1:8080:8080 \
  -e OSTUDIO_TRUSTED_PROXY_CIDRS="${PROXY_CIDR:?Set the trusted proxy CIDR}" \
  -e OPCUA_STUDIO_ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  -v "$PWD/data:/data" \
  -v "$PWD/certs:/certs:ro" \
  --mount type=bind,src="$PWD/secrets/admin_password.txt",target=/run/secrets/admin_password,readonly \
  ghcr.io/kevin-rieck/ostudio-web:0.1.0-alpha.1
```

Set `OSTUDIO_TRUSTED_PROXY_CIDRS` to exactly the CIDR your proxy connects from;
an empty or invalid value means the proxy's client-IP handling is not trusted.
The container listens on `0.0.0.0:8080` and serves only the root path.

## Operations

### Persistence and backup

Durable state is `/data/saved-connections.json` inside the container (your
`data/` directory). Sessions, watchlists, and Session Trends are in memory and
do not survive restarts. To back up, stop first so no write is in flight:

```sh
docker compose stop ostudio
cp data/saved-connections.json data/saved-connections.backup.json
docker compose start ostudio
```

Legacy desktop JSON import happens automatically at first start with the file
present; it is sanitized and backed up as a versioned `.bak` before
replacement. Stop the desktop application first and never run both as
concurrent writers of the same file.

### Admin password rotation

Replace `secrets/admin_password.txt` (keep owner `1000:1000`, mode `400`), then
recreate the service to pick up the replacement file. The new password applies at the next startup; the restart
also ends all active browser sessions because sessions are kept in memory.

```sh
docker compose up -d --force-recreate ostudio
```

### Client Certificate replacement

Replace files under `certs/` (same naming rules). They are revalidated whenever
a Saved Connection connects, so no restart is required. Keys are never copied
into `data/`.

### Restricting outbound OPC UA destinations

By default discovery and connections are unrestricted. Uncomment
`OSTUDIO_OPCUA_ALLOWED_HOSTS` (exact hostnames) and/or
`OSTUDIO_OPCUA_ALLOWED_ADDRESSES` (IPs or CIDRs) in `compose.yaml`, then
`docker compose up -d` to recreate the service. Invalid or empty rules prevent
startup on purpose; keep them unset while unused. Hostname rules trust current
DNS results, so also set address rules when destination addresses must be
constrained.

### Upgrading

```sh
# Edit the image tag in compose.yaml first.
docker compose pull ostudio
docker compose up -d
```

`data/` and `certs/` are preserved. Stop the old container cleanly (Compose
sends SIGTERM; the server restores Read-Only Mode, closes SSE, disconnects
bounded, and exits within 15 seconds) before the new one starts.

### Proxy trust

`compose.yaml` trusts only the fixed Caddy address `172.28.0.2/32` on the
`frontend` network. Do not widen
`OSTUDIO_TRUSTED_PROXY_CIDRS` unless another trusted proxy sits in front.

## What the Compose stack hardens

- `ostudio` runs as UID/GID `1000:1000` with a read-only root filesystem and
  writes only to `/data`; `/certs` is mounted read-only.
- `cap_drop: ALL` and `no-new-privileges` on the `ostudio` service.
- The `ostudio` service is unreachable except through Caddy (no published
  ports, private network only).
- The admin password is provided as a file secret, never an environment
  variable.
