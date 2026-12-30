import React from "react";
import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { SignedIn, SignedOut, RedirectToSignIn } from "@clerk/clerk-react";
import "./App.css";
import "./index.css";
import Navbar from "./components/Navbar/Navbar";
import {Home, Tasks, Notes, Analytics, Profile} from './container'
import NotesPage from './pages/Notes/NotesPage';
import Archive from './container/Notes/NotesArchive/Archive';
import Trash from './container/Notes/NotesTrash/Trash'
import Reminders  from "./container/Notes/NotesReminders/Reminders";

// Protected Route Component
const ProtectedRoute = ({ children }) => {
  return (
    <>
      <SignedIn>{children}</SignedIn>
      <SignedOut>
        <RedirectToSignIn />
      </SignedOut>
    </>
  );
};

function Workspace({ children }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  return <React.Fragment key={user?.id || 'demo'}>{children}</React.Fragment>;
}

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Router>
          <Navbar />
          <div className="content">
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/notes" element={<Workspace><NotesPage /></Workspace>}>
                <Route index element={<Notes />} />
                <Route path="reminders" element={<Reminders/>} />
                <Route path="archive" element={<Archive />} />
                <Route path="trash" element={<Trash/>} />
              </Route>
              <Route
                path="/home"
                element={
                  <ProtectedRoute>
                    <Home />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/tasks"
                element={
                  <Workspace><Tasks /></Workspace>
                }
              />
              <Route
                path="/analytics"
                element={
                  <ProtectedRoute>
                    <Analytics />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <Profile />
                  </ProtectedRoute>
                }
              />
            </Routes>
          </div>
        </Router>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
