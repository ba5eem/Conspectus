import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main>
      <h1>Conspectus</h1>
      <p>Observe. Analyze. Discover.</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
