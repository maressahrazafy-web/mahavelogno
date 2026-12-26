import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Facultatif pour « prisma generate » (lancé par npm install, avant la création du .env)
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
