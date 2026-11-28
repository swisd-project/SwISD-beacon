// 1. Relative path: src/index.ts
// 2. Description: Barrel file for SwISD-Beacon, enforcing single-step import depth.
// 3. Expects: The beacon's relay, gate, gateway, and client modules.
// 4. Provides: The public surface of the beacon library.
// 5. SPDX-License-Identifier: MPL-2.0
// 6. Copyright (c) 2026 Homahuki GmbH

export * from './gate.js';
export * from './relay.js';
export * from './gateway.js';
export * from './client.js';
export * from './config.js';
export * from './boot.js';
