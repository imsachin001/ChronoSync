import React, { createContext, useContext } from 'react';
import { useAuth as useClerkAuth, useUser } from '@clerk/clerk-react';

function demoToken() {
  const key = 'chronosync.demo';
  let token = localStorage.getItem(key);
  if (!token) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    token = 'demo.' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(key, token);
  }
  return token;
}

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const { isSignedIn, isLoaded, getToken } = useClerkAuth();
  const { user } = useUser();

  const getTokenWrapper = async () => {
    if (isSignedIn) {
      try {
        // Try to get a backend-verifiable token (JWT)
        let token = await getToken();
        if (!token) {
          // Try with a template if you have one set up in Clerk dashboard
          token = await getToken({ template: 'backend' });
        }
        return token;
      } catch (error) {
        console.error('Error getting token:', error);
        return null;
      }
    }
    return isLoaded ? demoToken() : null;
  };

  const logout = () => {
    // Clerk handles logout automatically
    // This is just for compatibility with existing code
  };

  const value = {
    isDemo: isLoaded && !isSignedIn,
    isAuthenticated: isSignedIn,
    isLoading: !isLoaded,
    user: user ? {
      id: user.id,
      name: user.fullName,
      email: user.primaryEmailAddress?.emailAddress,
      imageUrl: user.imageUrl
    } : null,
    getToken: getTokenWrapper,
    logout: () => {}
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}; 