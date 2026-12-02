// 1. Relative path: bin/swisd-beacon.ts
// 2. Description: The swisd-beacon CLI — `setup` writes a config template + systemd unit, `start` boots.
// 3. Expects: Node >= 22, tsx (run via the package's bin scripts). Config path: --config, BEACON_CONFIG, or ./beacon.config.json.
// 4. Provides: The runnable entrypoint the library alone never had.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

import { writeFileSync } from 'node:fs';
import process, { argv, env, exit } from 'node:process';
import { DEFAULT_CONFIG, loadConfig } from '../src/config.js';
import { startBeacon } from '../src/boot.js';

const CONFIG_FLAG = argv.indexOf('--config');
const configPath =
  CONFIG_FLAG !== -1 ? argv[CONFIG_FLAG + 1] : (env['BEACON_CONFIG'] ?? 'beacon.config.json');

const command = argv[2];

function usage(): void {
  console.log(`swisd-beacon — trusted-swarm-gated relay

usage: swisd-beacon <command> [--config <path>]

commands:
  setup   write a config template to <path> and print a systemd unit
  start   load <path> and boot the beacon (relay mode default; gateway via config)

hard law: no trusted swarm — no beacon. Fill swarmId (0x + 64 hex) and
trustedPeers before \`start\`, or the beacon refuses to exist.`);
}

if (!command || command === '--help' || command === '-h') {
  usage();
  exit(command ? 0 : 1);
}

if (command === 'setup') {
  writeFileSync(configPath, `${JSON.stringify(DEFAULT_CONFIG, null, '\t')}\n`);
  console.log(`wrote ${configPath} — fill swarmId and trustedPeers, then run \`swisd-beacon start\``);
  console.log(`
# systemd unit — hardened. Save as /etc/systemd/system/swisd-beacon.service,
# create the dedicated user (useradd -r -s /usr/sbin/nologin swisd-beacon),
# and adapt User=/ExecStart= to your install path. The beacon needs NO
# capabilities: keep the listen port above 1024.
[Unit]
Description=SwISD Beacon (trusted-swarm-gated relay)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=swisd-beacon
Group=swisd-beacon
WorkingDirectory=%E/SWISD_BEACON_HOME
ExecStart=/usr/bin/node --import tsx bin/swisd-beacon.ts start --config ${configPath}
Restart=on-failure
RestartSec=5

# --- containment: no shell, no writes, no new privileges, nothing but TCP ---
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallFilter=@system-service
# NOTE: MemoryDenyWriteExecute intentionally NOT set — V8 JIT needs executable
# memory; setting it would kill Node on boot.

[Install]
WantedBy=multi-user.target
`);
  exit(0);
}

if (command === 'start') {
  const config = loadConfig(configPath);
  const beacon = await startBeacon(config);
  console.log(`[beacon] swarm ${config.swarmId.slice(0, 10)}… mode=${config.mode} port=${config.listenPort}`);
  console.log(`[beacon] listening on: ${beacon.addresses.join(' ')}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void beacon.stop().then(() => exit(0));
    });
  }
} else {
  usage();
  exit(1);
}
