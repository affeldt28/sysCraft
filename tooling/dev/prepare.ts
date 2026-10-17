import { prepareDevelopment } from './config';

await prepareDevelopment();
process.stdout.write(
	'Local PGlite and authentication configuration prepared. First visit creates your administrator.\n',
);
