import { useEffect, useState } from 'react';
import { SignInButton } from '@clerk/clerk-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { makeAuthenticatedRequest } from '../utils/api';

export default function DemoBar() {
  const { isDemo, getToken } = useAuth();
  const [usage, setUsage] = useState(null);

  useEffect(() => {
    if (!isDemo) return;
    let request = 0;
    async function refresh() {
      const current = ++request;
      try {
        const data = await makeAuthenticatedRequest('/api/demo', {}, getToken);
        if (current === request) setUsage(data);
      } catch {
        if (current === request) setUsage(null);
      }
    }
    refresh();
    window.addEventListener('demoUsage', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      request++;
      window.removeEventListener('demoUsage', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [isDemo, getToken]);

  if (!isDemo) return null;
  return (
    <aside className="demo-bar" aria-live="polite">
      <strong>Guest demo</strong>
      {usage && <span>Remaining · <Link to="/notes">Notes ({usage.demoNotes})</Link>
        {' · '}<Link to="/tasks">Tasks ({usage.demoTasks})</Link>
        {' · '}AI prompts ({usage.demoPrompts})</span>}
      <SignInButton mode="modal"><button>Sign in</button></SignInButton>
      <small>Demo items stay separate from your account.</small>
    </aside>
  );
}
