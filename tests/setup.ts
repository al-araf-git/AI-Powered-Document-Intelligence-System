import "dotenv/config";
import path from "node:path";
import os from "node:os";

// never run tests against the real database
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://docintel:docintel_dev@localhost:5432/docintel_test";
process.env.UPLOAD_DIR = path.join(os.tmpdir(), "docintel-test-uploads");
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-123456";
process.env.EXTRACTOR = "rules";
process.env.ENABLE_EMBEDDINGS = "false";
