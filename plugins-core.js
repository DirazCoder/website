'use strict';

// Plugin policy, kept pure so it can be unit-tested: a plugin bundles skill
// names and MCP connector server ids; a disabled plugin hides its skills and
// connector tools from the AI. Server ids and tool metadata are untrusted text.

function normalizePlugin(raw) {
    const source = raw && typeof raw === 'object' ? raw : null;
    if (!source || typeof source.id !== 'string' || !source.id) return null;
    const clean = str => String(str).replace(/[^A-Za-z0-9_.\-]/g, '').slice(0, 120);
    return {
        id: source.id.slice(0, 80),
        name: String(source.name || 'Untitled plugin').trim().slice(0, 80) || 'Untitled plugin',
        description: String(source.description || '').slice(0, 500),
        skills: [...new Set((Array.isArray(source.skills) ? source.skills : []).map(clean).filter(Boolean))].slice(0, 50),
        connectors: [...new Set((Array.isArray(source.connectors) ? source.connectors : []).map(clean).filter(Boolean))].slice(0, 20),
        enabled: source.enabled !== false
    };
}

function normalizePlugins(raw) {
    const source = raw && typeof raw === 'object' ? raw : null;
    const list = Array.isArray(source?.plugins) ? source.plugins : [];
    const seen = new Set();
    const plugins = [];
    for (const item of list) {
        const plugin = normalizePlugin(item);
        if (!plugin || seen.has(plugin.id)) continue;
        seen.add(plugin.id);
        plugins.push(plugin);
    }
    return plugins;
}

// Only DISABLED plugins contribute to the blocklist. Enabled and unknown
// (deleted server, renamed skill) members stay available.
function disabledBlocklist(plugins) {
    const blocked = { servers: new Set(), skills: new Set() };
    for (const plugin of plugins) {
        if (plugin.enabled === false) {
            for (const id of plugin.connectors) blocked.servers.add(id);
            for (const name of plugin.skills) blocked.skills.add(name);
        }
    }
    return blocked;
}

function serverBlocked(serverId, blocklist) {
    return blocklist.servers.has(serverId);
}

function skillBlocked(skillName, blocklist) {
    return blocklist.skills.has(skillName);
}

// Agent tool list filter: drops tools coming from blocked MCP servers. Tools
// without a server id (built-in tools) always pass through.
function filterToolsForPlugins(tools, blocklist) {
    if (!blocklist.servers.size) return tools;
    return tools.filter(tool => {
        const serverId = tool && tool._pluginServerId;
        return !(serverId && serverBlocked(serverId, blocklist));
    });
}

module.exports = { normalizePlugin, normalizePlugins, disabledBlocklist, serverBlocked, skillBlocked, filterToolsForPlugins };
