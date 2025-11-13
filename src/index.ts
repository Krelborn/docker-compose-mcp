#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

// Create the MCP server
const server = new McpServer({
  name: "docker-compose-mcp-server",
  version: "1.0.0",
});

// Helper function to execute docker compose commands
async function executeDockerCompose(
  composeFile: string,
  command: string
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execAsync(
      `docker compose -f "${composeFile}" ${command}`,
      { timeout: 60000 } // 60 second timeout
    );
    return result;
  } catch (error: unknown) {
    if (error instanceof Error && "stdout" in error && "stderr" in error) {
      return {
        stdout: (error as any).stdout || "",
        stderr: (error as any).stderr || "",
      };
    }
    throw error;
  }
}

// Tool 1: Update Docker Compose containers (down, pull, up)
const UpdateInputShape = {
  compose_file: z
    .string()
    .describe("Absolute path to the docker-compose.yml file"),
  detached: z
    .boolean()
    .default(true)
    .describe("Run containers in detached mode (default: true)"),
};

const UpdateInputSchema = z.object(UpdateInputShape).strict();

server.registerTool(
  "docker_compose_update",
  {
    title: "Update Docker Compose Containers",
    description: `Update Docker Compose containers by stopping them, pulling latest images, and restarting.

This tool executes the standard update workflow:
1. Stop running containers (docker compose down)
2. Pull latest images (docker compose pull)
3. Start containers with new images (docker compose up -d)

Args:
  - compose_file (string): Absolute path to the docker-compose.yml file
  - detached (boolean): Run containers in detached mode (default: true)

Returns:
  A summary of each step's output, including:
  - Which containers were stopped
  - Which images were pulled/updated
  - Which containers are now running
  - Any errors encountered during the process

Examples:
  - Use when: "Update my chemdraw containers"
  - Use when: "Pull latest images and restart docker compose"
  
Error Handling:
  - If 'down' fails, continues to 'pull' (containers may not be running)
  - If 'pull' fails, does not proceed to 'up'
  - If 'up' fails, reports error details`,
    inputSchema: UpdateInputShape,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true, // Stops containers
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async (params: z.infer<typeof UpdateInputSchema>) => {
    const results: string[] = [];
    let shouldContinue = true;

    // Step 1: docker compose down
    results.push("=== Step 1: Stopping containers ===");
    try {
      const downResult = await executeDockerCompose(
        params.compose_file,
        "down"
      );
      if (downResult.stdout) results.push(downResult.stdout.trim());
      if (downResult.stderr) results.push(downResult.stderr.trim());
    } catch (error) {
      results.push(
        `Warning: 'docker compose down' encountered an issue (containers may not be running)`
      );
      if (error instanceof Error) {
        results.push(`Details: ${error.message}`);
      }
      // Continue anyway - containers might not be running
    }

    // Step 2: docker compose pull
    results.push("\n=== Step 2: Pulling latest images ===");
    try {
      const pullResult = await executeDockerCompose(
        params.compose_file,
        "pull"
      );
      if (pullResult.stdout) results.push(pullResult.stdout.trim());
      if (pullResult.stderr) results.push(pullResult.stderr.trim());
    } catch (error) {
      results.push(`Error: 'docker compose pull' failed`);
      if (error instanceof Error) {
        results.push(`Details: ${error.message}`);
      }
      shouldContinue = false;
    }

    // Step 3: docker compose up (only if pull succeeded)
    if (shouldContinue) {
      results.push("\n=== Step 3: Starting containers ===");
      try {
        const upCommand = params.detached ? "up -d" : "up";
        const upResult = await executeDockerCompose(
          params.compose_file,
          upCommand
        );
        if (upResult.stdout) results.push(upResult.stdout.trim());
        if (upResult.stderr) results.push(upResult.stderr.trim());

        // Get container status
        results.push("\n=== Container Status ===");
        const psResult = await executeDockerCompose(params.compose_file, "ps");
        if (psResult.stdout) results.push(psResult.stdout.trim());
      } catch (error) {
        results.push(`Error: 'docker compose up' failed`);
        if (error instanceof Error) {
          results.push(`Details: ${error.message}`);
        }
      }
    } else {
      results.push("\nSkipped starting containers due to pull failure");
    }

    return {
      content: [
        {
          type: "text",
          text: results.join("\n"),
        },
      ],
    };
  }
);

// Tool 2: Run arbitrary docker compose command
const CommandInputShape = {
  compose_file: z
    .string()
    .describe("Absolute path to the docker-compose.yml file"),
  command: z
    .string()
    .describe("Docker compose command to run (e.g., 'ps', 'logs', 'restart')"),
};

const CommandInputSchema = z.object(CommandInputShape).strict();

server.registerTool(
  "docker_compose_command",
  {
    title: "Run Docker Compose Command",
    description: `Execute any docker compose command for a specific compose file.

This tool allows running arbitrary docker compose commands like:
- ps: List containers
- logs: View container logs
- restart: Restart services
- stop/start: Stop or start services
- exec: Execute commands in running containers

Args:
  - compose_file (string): Absolute path to the docker-compose.yml file
  - command (string): Docker compose command to run (everything after 'docker compose -f file.yml')

Returns:
  The stdout and stderr output from the docker compose command

Examples:
  - Use when: "Show me the logs for my docker containers"
  - Use when: "List running docker compose services"
  - Use when: "Restart the web service"`,
    inputSchema: CommandInputShape,
    annotations: {
      readOnlyHint: false, // Depends on the command
      destructiveHint: false, // Depends on the command
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async (params: z.infer<typeof CommandInputSchema>) => {
    try {
      const result = await executeDockerCompose(
        params.compose_file,
        params.command
      );
      const output: string[] = [];

      if (result.stdout) {
        output.push("=== Output ===");
        output.push(result.stdout.trim());
      }

      if (result.stderr) {
        output.push("\n=== Errors/Warnings ===");
        output.push(result.stderr.trim());
      }

      if (output.length === 0) {
        output.push("Command executed successfully with no output");
      }

      return {
        content: [
          {
            type: "text",
            text: output.join("\n"),
          },
        ],
      };
    } catch (error) {
      let errorMessage = "Failed to execute docker compose command";
      if (error instanceof Error) {
        errorMessage = `Error: ${error.message}`;
      }

      return {
        content: [
          {
            type: "text",
            text: errorMessage,
          },
        ],
        isError: true,
      };
    }
  }
);

// Start the server with stdio transport
async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Docker Compose MCP server running on stdio");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
