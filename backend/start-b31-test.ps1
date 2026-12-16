$env:DATABASE_URL="postgresql://postgres:1234567890@localhost:5432/sentrix_test?schema=public"
$env:JWT_SECRET="test-jwt-secret-for-integration-tests"
$env:REDIS_URL="redis://127.0.0.1:6379"
$env:PORT="3000"
$env:CORS_ORIGIN="http://localhost:5173"
npx tsx src/server.ts
