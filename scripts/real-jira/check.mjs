import { j, SITE } from './jira.mjs';
const me = await j('GET', '/rest/api/3/myself'); console.log('signed in as', me.displayName, '| site', SITE);
const projects = await j('GET', '/rest/api/3/project/search?maxResults=50'); console.log('projects', projects.values.map(p => `${p.key} (${p.projectTypeKey}, ${p.style})`));
try { const b = await j('GET', '/rest/agile/1.0/board?maxResults=50'); console.log('boards', b.values.map(x => `${x.id} ${x.name} ${x.type} ${x.location?.projectKey}`)); } catch (e) { console.log('boards error', e.message); }
