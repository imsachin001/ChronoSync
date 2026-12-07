import { verifyToken } from '@clerk/backend';
import { prisma } from '../config/prisma.js';

export const clerkAuth = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
      return res.status(401).json({ message: 'No token provided' });
    }
    
    if (!CLERK_SECRET_KEY) {
      console.error('CLERK_SECRET_KEY is not set');
      return res.status(500).json({ message: 'Server configuration error' });
    }

    const secretKey = process.env.CLERK_SECRET_KEY;
    if (!secretKey) {
      console.error('CLERK_SECRET_KEY is not set');
      return res.status(500).json({ message: 'Server configuration error' });
    }

    const payload = await verifyToken(token, { secretKey });

    // Add user info to request
    const user = {
      id: payload.sub,
      email: payload.email,
      firstName: payload.first_name,
      lastName: payload.last_name,
      fullName: payload.name
    };

    await prisma.user.upsert({
      where: { id: user.id },
      create: user,
      update: Object.fromEntries(Object.entries(user).filter(([key, value]) => key !== 'id' && value != null))
    });

    req.user = user;
    req.userId = user.id;
    next();
  } catch (error) {
    if (error?.name === 'TokenVerificationError' || error?.status === 401) {
      console.error('Clerk token verification failed:', error.message);
      return res.status(401).json({ message: 'Invalid token' });
    }
    console.error('Unable to prepare authenticated user record:', error);
    return res.status(500).json({ message: 'Unable to initialize user data' });
  }
}; 