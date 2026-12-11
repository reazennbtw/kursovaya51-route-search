# Ubuntu final deployment and SSH checklist

These files are templates for a dedicated Ubuntu Server 24.04 VM, not for the Arch host. They assume the project is installed at `/opt/kursovaya51` and Node.js 24 is installed at `/opt/node24/bin/node` per the coursework guide.

## Install on the Ubuntu VM

1. Transfer the updated project folder to Ubuntu and place its contents in `/opt/kursovaya51`. Keep the synchronized `package-lock.json` from the working project.
2. Install required system packages and enable OpenSSH:

   ```bash
   sudo apt update
   sudo apt install -y openssh-server nginx curl
   sudo systemctl enable --now ssh
   ```

3. Install Node.js 24 according to the coursework guide and verify `/opt/node24/bin/node --version`.
4. Create service account and persistent data directory:

   ```bash
   sudo groupadd --system kursovaya51 2>/dev/null || true
   sudo useradd --system --gid kursovaya51 --home-dir /nonexistent --shell /usr/sbin/nologin kursovaya51 2>/dev/null || true
   sudo install -d -o kursovaya51 -g kursovaya51 -m 0750 /var/lib/kursovaya51
   sudo chown -R root:kursovaya51 /opt/kursovaya51
   sudo find /opt/kursovaya51 -type d -exec chmod 0750 {} +
   sudo find /opt/kursovaya51 -type f -exec chmod 0640 {} +
   cd /opt/kursovaya51 && sudo npm ci --omit=dev
   ```

   If `npm ci` says the lock file is out of sync, stop and transfer the `package-lock.json` created by `npm install` in the working project. Do not ignore a mismatched lock file in the submission.

5. Install the service files and Nginx configuration:

   ```bash
   sudo install -m 0644 deploy/systemd/kursovaya51-api.service /etc/systemd/system/
   sudo install -m 0644 deploy/systemd/kursovaya51-worker.service /etc/systemd/system/
   sudo install -m 0644 deploy/nginx/kursovaya51.conf /etc/nginx/sites-available/kursovaya51
   sudo rm -f /etc/nginx/sites-enabled/default
   sudo ln -sfn /etc/nginx/sites-available/kursovaya51 /etc/nginx/sites-enabled/kursovaya51
   sudo nginx -t
   sudo systemctl daemon-reload
   sudo systemctl enable --now kursovaya51-api kursovaya51-worker nginx
   ```

   These commands assume this is a fresh, dedicated coursework VM. Do not remove the default Nginx site on a machine hosting another website.

6. Confirm from inside Ubuntu:

   ```bash
   systemctl is-active kursovaya51-api kursovaya51-worker nginx
   curl -fsS http://127.0.0.1:3000/api/health
   curl -fsS http://127.0.0.1/api/health
   ```

   Both health requests should report `status=ok`, `version` non-empty and `topic=51`.

## Port forwarding and SSH test from the host

For VirtualBox NAT, set these rules in the powered-off VM settings:

| Name | Host IP | Host port | Guest port |
|---|---|---:|---:|
| SSH | `127.0.0.1` | `2222` | `22` |
| WEB | `127.0.0.1` | `8080` | `80` |

From the host, test login with the Ubuntu installer account:

```bash
ssh -p 2222 student@127.0.0.1
```

Replace `student` with the account created during installation. Once connected, run `hostname`, `whoami`, and `cat /etc/os-release`. Then run the checks below:

```bash
systemctl is-active kursovaya51-api kursovaya51-worker nginx
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1/api/health
journalctl -u kursovaya51-api -n 50 --no-pager
journalctl -u kursovaya51-worker -n 50 --no-pager
```

Open `http://127.0.0.1:8080/` in the host browser and submit the `fixtures/51` CSV files for A → D. Confirm the result has cost 6, refresh the page, reopen the same job from history, and download `route.json`.

The `127.0.0.1:2222` and `127.0.0.1:8080` rules are host-only. A teacher on another computer cannot use those URLs. For external checks you need a teacher-approved reachable host, VPN, or public server route. Configure any requested root SSH access only as agreed with the instructor, use a unique temporary credential or instructor-provided public key, and never put passwords or private keys in the project archive.

## Reboot test

Reboot the VM and repeat `systemctl is-active`, both health requests, the SSH login, the browser test and the result-download test. Save actual outputs and dates for the coursework report.
