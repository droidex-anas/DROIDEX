// Gives a copy its own name, since all of them run on one machine.
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import process from 'node:process';

const { COPY_NAME = '' } = process.env;
os.hostname = () => COPY_NAME;
syncBuiltinESMExports();
