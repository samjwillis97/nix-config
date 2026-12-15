import { ConfigError, loadConfig, type ReceiverConfig } from "./config";
import { startReceiver } from "./server";

function configurationOrExit(): ReceiverConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    console.error(`supernote-opencode-receiver: ${error.message}`);
    process.exit(1);
  }
}

const config = configurationOrExit();
const receiver = await startReceiver(config);
console.log(`supernote-opencode-receiver listening on ${receiver.url}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) {
    return;
  }
  stopping = true;
  console.log(`supernote-opencode-receiver received ${signal}; shutting down`);
  await receiver.stop();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
