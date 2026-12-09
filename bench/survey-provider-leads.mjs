import {surveyProviderLeads} from '../provider-leads.mjs';

try {
  console.log(JSON.stringify(await surveyProviderLeads(process.argv.slice(2)),null,2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
