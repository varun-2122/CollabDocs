import { useState, useEffect } from 'react';
import { DocumentEditor } from './components/DocumentEditor';
import { Dashboard } from './components/Dashboard';
import { AuthProvider } from './context/AuthContext';

function App() {
  const [currentHash, setCurrentHash] = useState(() => window.location.hash);

  useEffect(() => {
    const handleHashChange = () => {
      setCurrentHash(window.location.hash);
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const normalizedKey = currentHash.split('?')[0].replace(/^#/, '').trim();
  const isEditingDoc = normalizedKey.startsWith('doc-') || normalizedKey.startsWith('view-');

  return (
    <AuthProvider>
      <div>
        {isEditingDoc ? (
          <DocumentEditor key={normalizedKey} routeKey={normalizedKey} />
        ) : (
          <Dashboard />
        )}
      </div>
    </AuthProvider>
  );
}

export default App;
