import {discoverOpenRouter} from '../src/discovery.mjs';

try {
  console.log(JSON.stringify(await discoverOpenRouter(),null,2));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
