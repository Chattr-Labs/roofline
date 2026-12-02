import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { StoreProvider, useStore } from './store.tsx';
import { AuthGate } from './auth.tsx';
import { Nav, Toast } from './components/common.tsx';
import { Tonight } from './screens/Tonight.tsx';
import { Looks } from './screens/Looks.tsx';
import { Playlists } from './screens/Playlists.tsx';
import { LookEditor } from './screens/LookEditor.tsx';
import { Schedule } from './screens/Schedule.tsx';
import { MapReview } from './screens/MapReview.tsx';
import { Scan } from './screens/Scan.tsx';
import { Setup } from './screens/Setup.tsx';

function Shell() {
  const { snap, connected } = useStore();
  const loc = useLocation();
  const phone = loc.pathname.startsWith('/scan');
  if (!snap) {
    return (
      <div className="page">
        <main>
          <p className="hint">{connected ? 'Loading…' : 'Connecting to the Roofline server…'}</p>
        </main>
      </div>
    );
  }
  return (
    <>
      {!phone && <Nav />}
      <Routes>
        <Route path="/" element={<Tonight />} />
        <Route path="/looks" element={<Looks />} />
        <Route path="/looks/:id" element={<LookEditor />} />
        <Route path="/playlists" element={<Playlists />} />
        <Route path="/playlists/:id" element={<Playlists />} />
        {/* The Effects screen became part of the look editor. */}
        <Route path="/effects" element={<Navigate to="/looks/new" replace />} />
        <Route path="/schedule" element={<Schedule />} />
        <Route path="/map" element={<MapReview />} />
        <Route path="/scan" element={<Scan />} />
        <Route path="/setup" element={<Setup />} />
        <Route path="*" element={<Tonight />} />
      </Routes>
      <Toast />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthGate>
        <StoreProvider>
          <Shell />
        </StoreProvider>
      </AuthGate>
    </BrowserRouter>
  );
}
