import { workspaceAuth, demoUsage } from './middleware/demo.js';
import express from "express";
import cors from "cors";
import taskRoutes from "./routes/taskRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import noteRoutes from "./routes/noteRoutes.js";
import aiRoutes from "./routes/aiRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import { clerkAuth } from "./middleware/clerkAuth.js";
import dotenv from 'dotenv';
import { initializeSchedulers } from "./utils/notificationScheduler.js";
import { testEmailConfiguration } from "./utils/notificationService.js";
import { startWorker } from "./workers/scheduleWorker.js";
import { prisma } from "./config/prisma.js";
import { configureRuntimeDatabase } from "./utils/postgresAppConfig.js";

// Load environment variables
dotenv.config();

const PORT = process.env.PORT || 5000;

const app = express();
let databaseConnected = false;
let scheduleWorker;
app.use(express.json());

// Configure CORS for both local dev and production
const allowedOrigins = [
  "http://localhost:5173",  // Vite dev server (default)
  "http://localhost:5174",  // Vite dev server (if port 5173 is taken)
  "http://localhost:3000",  // Alternative local port
  "https://deployed-chronosync.vercel.app", // Production
  "https://chronosync-1.onrender.com" // Production backend
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// Handle preflight requests explicitly
app.options('*', cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

async function startServer() {
  try {
    configureRuntimeDatabase();
    await prisma.$connect();
    databaseConnected = true;
    console.log("PostgreSQL connected successfully!");

    initializeSchedulers();
    testEmailConfiguration();
    scheduleWorker = startWorker();
    const server = app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

    const shutdown = async signal => {
      console.log(`[server] ${signal} received; shutting down`);
      server.close(async () => {
        await scheduleWorker?.close();
        databaseConnected = false;
        await prisma.$disconnect();
        process.exit(0);
      });
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    console.error("PostgreSQL connection error:", error);
    try {
      await prisma.$disconnect();
    } catch (disconnectError) {
      console.error("PostgreSQL disconnect failed:", disconnectError);
    }
    process.exitCode = 1;
  }
}

// Test authentication route using Clerk
app.get('/api/test-auth', clerkAuth, (req, res) => {
  res.json({ 
    message: 'Authentication successful',
    user: req.user
  });
});

app.get('/api/demo', workspaceAuth, demoUsage);
app.use('/api/tasks', workspaceAuth, taskRoutes);

// Use chat routes with Clerk auth
app.use('/api/chats', clerkAuth, chatRoutes);

// Use notes routes with Clerk auth
app.use('/api/notes', workspaceAuth, noteRoutes);

// Use AI routes with Clerk auth
app.use('/api/ai', workspaceAuth, aiRoutes);

// Use notification routes with Clerk auth
app.use('/api/notifications', clerkAuth, notificationRoutes);

// Add server health check
app.get('/api/status', (req, res) => {
  res.json({
    server: 'running',
    postgresql: databaseConnected ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString()
  });
});

startServer();
