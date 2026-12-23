import { mkdir, writeFile } from 'node:fs/promises';
import { validateAgentCommand } from '../extension/core/local-agent.js';
// Operator creates reviewed commands locally; no web endpoint accepts arbitrary
// commands or JavaScript. JSON input avoids shell interpolation of descriptions.
const input = process.argv[2];
if (!input) throw Error('Provide a JSON command argument');
const command = validateAgentCommand(JSON.parse(input));
const directory = new URL('../data/agent/inbox/', import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL(`${command.id}.json`, directory), JSON.stringify(command, null, 2), { flag: 'wx' });
console.log(`Queued ${command.action}: ${command.id}`);
