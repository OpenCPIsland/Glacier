/**
 * Server Configuration
 *
 * Centralized configuration for the CPI Web API.
 * Environment variables can override defaults for production deployment.
 *
 * Data files are synced from ReferenceProjects/cpi-web-service/src/main/resources/
 */

// =============================================================================
// Data File Loading - Bun loads .json modules natively, no fs boilerplate needed
// =============================================================================

// Ports reach the client as JSON numbers (JoinRoomData.tcpPort is an int;
// a string stops the client's JSON mapper), so env values are parsed and a
// bad one stops startup.
function portFromEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a port number (got ${JSON.stringify(raw)})`);
    return port;
}

const config = {
    // Server settings
    server: {
        port: portFromEnv('PORT', 3050),
        host: process.env.HOST || '0.0.0.0'
    },

    // Disney Mix app support (docs/MIX_API.md section 2).
    mix: {
        // Version the cpipe manifest gives the boot config file
        // (donotcopy/n7c4c656). The app refetches the file when it changes,
        // so the default (server start time) makes a restart push a new
        // config without rebuilding the app.
        cpipeConfigVersion: Number(process.env.MIX_CPIPE_CONFIG_VERSION) || Math.floor(Date.now() / 1000)
    },
    // Content identifiers
    //should be changed to actual content info
    content: {
        clientVersion: '1.13.0',
        contentVersion: 'live',
        abTestGroup: 'NONE'
    },
};
export default config;

