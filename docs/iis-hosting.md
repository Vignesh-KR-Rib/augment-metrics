# IIS Hosting — Required Changes

Checklist for publishing the dashboard to IIS as a single site (Angular at `/`,
.NET API as a sub‑application at `/api`).

> **Hard constraints**:
> 1. The existing **Default Web Site** and any other site already listening
>    on port **80** must not be modified. Do **not** add, remove, or edit any
>    binding on port 80, and do not change the Default Web Site in any way.
>    The new dashboard site binds to its own dedicated, currently‑unused TCP
>    port (the rest of this doc uses **8080** as a placeholder — substitute
>    whatever free port your environment standardises on).
> 2. **VPN‑only reachability.** This deployment is reachable only from
>    inside the corporate VPN network — requests must originate from a host
>    already on the same network the operator's VPN connects them to. The
>    site is not meant to be exposed to the public internet, an untrusted
>    LAN, or any additional network segment. Exactly **one** inbound
>    firewall rule is created by the install script, and it is tightly
>    scoped to: TCP on the chosen port only, the **Private** profile only,
>    and the **VPN `InterfaceAlias`** only. No other ports, profiles, or
>    interfaces are widened; no `netsh advfirewall` edits; no firewall‑
>    manager UI changes.

## Server prerequisites

- [ ] IIS installed with the **URL Rewrite** module.
- [ ] **ASP.NET Core Hosting Bundle** for **.NET 10** installed (matches
  `TargetFramework` in `backend/AugmentMetrics.Api.csproj`).
- [ ] Pick an unused TCP port for the new site (assumed **8080** below).
  Confirm it is free before publishing:
  ```powershell
  netstat -ano | Select-String ":8080\s"   # should print nothing
  Get-WebBinding | Where-Object { $_.bindingInformation -like "*:8080:*" }
  ```
- [ ] Windows Firewall: the install script creates **exactly one** inbound
  rule (`augment-metrics-vpn-inbound`), TCP on the chosen port, scoped to
  the `Private` profile and the VPN `InterfaceAlias` (default
  `RIB Development Environment`). No other firewall changes are made.
  Override the defaults via the script parameters if your VPN adapter has
  a different alias or you need a different rule name:

  ```powershell
  .\deploy\Install-AugmentMetricsIis.ps1 `
      -VpnInterfaceAlias 'Your VPN Adapter Name' `
      -FirewallProfile   Private `
      -FirewallRuleName  augment-metrics-vpn-inbound
  ```

  If the VPN adapter is not currently connected when the script runs,
  rule creation is **skipped** with a warning rather than producing a
  dangling rule — connect to the VPN and re‑run.

## Code / config changes — backend

- [ ] **`backend/Program.cs`** — remove the dev‑only CORS policy (frontend and
  API will share an origin under IIS):
  - Delete the `builder.Services.AddCors(...)` block.
  - Delete the `app.UseCors();` line.
- [ ] **`backend/appsettings.json`** — remove the checked‑in `Augment:ApiToken`
  value. Source it from one of:
  - environment variable `Augment__ApiToken` on the app pool, or
  - `appsettings.Production.json` excluded from source control, or
  - a secret store (Azure Key Vault, Windows DPAPI, etc.).
- [ ] **`backend/appsettings.json`** — decide on SQLite location. Either:
  - keep `Storage:DbPath = "data/metrics.db"` (resolves under the publish
    folder), **or**
  - set an absolute path outside the publish folder (recommended so
    re‑deploys don't wipe data), e.g. `C:\ProgramData\AugmentMetrics\metrics.db`.
- [ ] Optionally tighten `AllowedHosts` from `"*"` to the hostname(s) the site
  will actually serve.

## Code / config changes — frontend

- [ ] **`frontend/proxy.conf.json`** — no change needed; it's only used by
  `ng serve`. Confirm the production build doesn't reference it.
- [ ] Verify all API calls use the relative path `/api/...` (no hard‑coded
  `http://localhost:5030`). Search the `frontend/src` tree before publishing.
- [ ] Add a `web.config` to the published frontend output for SPA routing and
  to keep `/api/*` from being rewritten to `index.html`. Place it next to
  `index.html` after `ng build`:

  ```xml
  <configuration>
    <system.webServer>
      <rewrite>
        <rules>
          <rule name="Angular SPA" stopProcessing="true">
            <match url=".*" />
            <conditions logicalGrouping="MatchAll">
              <add input="{REQUEST_FILENAME}" matchType="IsFile" negate="true" />
              <add input="{REQUEST_FILENAME}" matchType="IsDirectory" negate="true" />
              <add input="{REQUEST_URI}" pattern="^/api(/|$)" negate="true" />
            </conditions>
            <action type="Rewrite" url="/index.html" />
          </rule>
        </rules>
      </rewrite>
    </system.webServer>
  </configuration>
  ```

## Build & publish commands

- [ ] Backend:
  ```bash
  cd backend
  dotnet publish -c Release -o C:\inetpub\augment-metrics\api
  ```
- [ ] Frontend:
  ```bash
  cd frontend
  ng build --configuration production --base-href /
  ```
  Copy `frontend/dist/augment-metrics/browser/*` to
  `C:\inetpub\augment-metrics\web` and drop the `web.config` above alongside
  `index.html`.

## IIS configuration

- [ ] Create site **AugmentMetrics**:
  - Physical path: `C:\inetpub\augment-metrics\web`
  - Binding: `http`, IP address `*` (or a specific server IP), port **`8080`**,
    host name **left blank**. **Do not bind to port 80.** Do not modify any
    binding on the Default Web Site or any other existing site.
  - Verify after creation:
    ```powershell
    Get-WebBinding -Name "AugmentMetrics"
    # bindingInformation should be "*:8080:" (or "<ip>:8080:")
    Get-WebBinding -Name "Default Web Site"
    # must be unchanged from before this deploy
    ```
- [ ] Add application under the site:
  - Alias: `api`
  - Physical path: `C:\inetpub\augment-metrics\api`
  - App pool: **new** pool, **.NET CLR version = No Managed Code**.
- [ ] App pool tuning (so the SQLite write worker stays alive):
  - Idle Time‑out: `0`
  - Start Mode: `AlwaysRunning`
  - Site → Advanced Settings → Preload Enabled: `True`
- [ ] File system permissions: grant `IIS AppPool\<api-pool-name>` **Modify**
  on the SQLite directory (publish `data` folder or the absolute path chosen
  above).

## Coexisting with the existing site on port 80

The new site lives on its own port, so the Default Web Site and anything else
on port 80 are left **completely untouched**. There is no host‑header juggling
to do, no hostname to reserve, no DNS change required for basic access.

- [ ] Confirm the Default Web Site bindings are byte‑identical before and
  after the deploy:
  ```powershell
  # Run before and after — output must match.
  Get-WebBinding -Name "Default Web Site" |
    Select-Object protocol, bindingInformation, sslFlags
  ```
- [ ] Optional: if you still want a friendly hostname (e.g. `metrics`) you
  can add a **second** binding on port 8080 with a host header (`*:8080:metrics`)
  on the **new** site only. Do not add hostnames to existing sites.
- [ ] If the server already runs an HTTP reverse proxy on port 80 and you
  *want* `/metrics` to reach this site, route it inside that proxy to
  `http://127.0.0.1:8080/`. The reverse proxy's own port‑80 listener stays
  as it is; this doc does not require changing it.

## Peer access from the VPN

The site binding sets a host header (`augment-metrics`), so peers must send
that `Host` header to reach the dashboard. Two equivalent options:

- [ ] **Hosts entry on the peer** (matches what the install script does on
  the server for `127.0.0.1`). Append to `C:\Windows\System32\drivers\etc\hosts`
  on the peer machine, replacing `<server-vpn-ip>` with the server's
  VPN‑internal IP:

  ```
  <server-vpn-ip>    augment-metrics
  ```

  Then browse to `http://augment-metrics:8080/`.

- [ ] **Direct IP + explicit `Host` header** (no peer changes, useful for
  quick CLI checks):

  ```powershell
  Invoke-RestMethod -Uri http://<server-vpn-ip>:8080/api/today `
                    -Headers @{ Host = 'augment-metrics' }
  ```

If a peer reports "site can't be reached", check from the peer in this
order: `Test-NetConnection <server-vpn-ip> -Port 8080` (reachability), then
the `Host` header (host‑header binding), then VPN routing.

## Security posture

This deployment is **VPN‑internal only**. Reachability is enforced by the
single inbound firewall rule (Private profile, VPN `InterfaceAlias` only)
plus the VPN's own routing.

- [ ] Confirm `Augment:ApiToken` is no longer in any committed file or in the
  publish output.
- [ ] Add at least one of the following in front of `/api`: Windows
  Authentication, an API key check, or reverse‑proxy auth — there is currently
  no auth on the metrics endpoints.
- [ ] Do **not** widen the inbound rule to additional ports, profiles, or
  interfaces, and do **not** add any other firewall rule for this site. If
  wider access is ever requested, that is a separate change request —
  explicitly out of scope for this deployment.
- [ ] No outbound rules are required. Windows Firewall is stateful, so reply
  traffic on the established inbound connection flows back automatically;
  the backend's outbound HTTP rides the default `Allow` outbound action.
  Verify with `Get-NetFirewallProfile | Select Name, DefaultOutboundAction`
  — every profile should show `Allow`.
- [ ] TLS is **not** configured here. If the team later decides to add TLS
  for intra‑VPN traffic, do it on a separate, currently‑unused HTTPS port
  (do not bind 443 if it would clash with an existing site) and update the
  inbound rule's `LocalPort` to match — keep the `Profile` and
  `InterfaceAlias` scoping.

## Smoke test

Run these from a host already on the same VPN network as the server (the
server itself, an RDP session into it, or a peer workstation on the VPN).
The URLs below assume the default host header `augment-metrics` and port
`8080`; substitute the values you used if you customised them. Replace
`<server-vpn-ip>` with the server's VPN‑internal IP where shown.

- [ ] `http://augment-metrics:8080/` loads the dashboard (requires either
  the loopback hosts entry the install script adds, or a peer hosts entry
  pointing at the server's VPN IP — see *Peer access*).
- [ ] `http://augment-metrics:8080/api/<known-endpoint>` returns JSON
  (not the SPA HTML).
- [ ] Deep link such as `http://augment-metrics:8080/some/route` reloads
  cleanly (SPA fallback works).
- [ ] SQLite file is created and written to on first request.
- [ ] **Firewall rule check**: exactly one rule exists and is correctly
  scoped:
  ```powershell
  $r = Get-NetFirewallRule -DisplayName 'augment-metrics-vpn-inbound'
  $r | Format-List DisplayName, Direction, Action, Enabled, Profile
  $r | Get-NetFirewallPortFilter      | Format-List Protocol, LocalPort
  $r | Get-NetFirewallInterfaceFilter | Format-List InterfaceAlias
  # Expect: Inbound / Allow / True / Private; TCP / 8080;
  #         InterfaceAlias = 'RIB Development Environment' (or your VPN alias).
  ```
- [ ] **Single‑rule check**: only that one enabled rule allows TCP 8080:
  ```powershell
  Get-NetFirewallPortFilter -Protocol TCP |
      Where-Object LocalPort -eq 8080 |
      ForEach-Object { $_ | Get-NetFirewallRule } |
      Where-Object Enabled -eq 'True' |
      Select-Object DisplayName, Direction, Action, Profile
  # Expect: exactly one row — augment-metrics-vpn-inbound.
  ```
- [ ] **Network scope check**: the site is **not** reachable from a host
  that is not on the VPN (verify from an off‑VPN machine, e.g. a phone
  hotspot — `Test-NetConnection <server-vpn-ip> -Port 8080` should report
  `TcpTestSucceeded : False`).
- [ ] **Regression check**: the Default Web Site (and anything else
  previously served on port 80) still responds exactly as before — same
  URL, same content, same bindings. No additional firewall rule beyond
  `augment-metrics-vpn-inbound` was created.
