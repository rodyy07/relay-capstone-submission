import { db } from './db.js';
import { seedWorkflows } from './workflow.js';

seedWorkflows();
console.log('Seed workflows loaded.');
db.close();
