import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSettings } from './db';
import { resumePending } from './ingest/pipeline';
import { useRoute } from './ui/router';
import { UIProvider } from './ui/kit';
import Create from './pages/Create';
import Quiz from './pages/Quiz';
import Quizzes from './pages/Quizzes';
import Runner from './pages/Runner';
import Results from './pages/Results';
import SettingsPage from './pages/Settings';

const NAV = [
  { id: 'create', label: 'Create' },
  { id: 'quizzes', label: 'My quizzes' },
  { id: 'settings', label: 'Settings' },
];

function Shell() {
  const route = useRoute();
  const busy = useLiveQuery(() => db.documents.where('status').anyOf('queued', 'processing').count(), [], 0);
  const quizCount = useLiveQuery(() => db.exams.count(), [], 0);
  useEffect(() => {
    getSettings().then(() => resumePending()).catch(console.error);
  }, []);
  const page = route.path[0] || 'create';
  let content;
  let active = page;
  switch (page) {
    case 'quiz': content = <Quiz route={route} />; active = 'quizzes'; break;
    case 'quizzes': content = <Quizzes />; break;
    case 'run': content = <Runner attemptId={route.path[1]} view={null} />; active = 'quizzes'; break;
    case 'results': content = <Results attemptId={route.path[1]} />; active = 'quizzes'; break;
    case 'settings': content = <SettingsPage />; break;
    default: content = <Create />; active = 'create';
  }
  return (
    <div className="shell">
      <header className="topnav">
        <a href="#/create" className="logo" aria-label="NOEMA home">
          <svg width="30" height="30" viewBox="0 0 40 40" aria-hidden="true">
            <rect x="2" y="2" width="36" height="36" rx="10" fill="#4169e1" />
            <path d="M13 28V12l14 16V12" stroke="#fff" strokeWidth="3.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>NOEMA</span>
          <span className="logo-sub">Quiz maker</span>
        </a>
        <nav aria-label="Main">
          {NAV.map((n) => (
            <a key={n.id} href={`#/${n.id}`} className={active === n.id ? 'active' : ''}>
              {n.label}
              {n.id === 'quizzes' && quizCount > 0 && <span className="count">{quizCount}</span>}
            </a>
          ))}
        </nav>
        {busy > 0 && <span className="reading"><span className="dot amber pulse" /> Reading {busy} file(s)…</span>}
      </header>
      <main className="main">{content}</main>
    </div>
  );
}

export default function App() {
  return (
    <UIProvider>
      <Shell />
    </UIProvider>
  );
}
