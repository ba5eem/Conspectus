import { AboutPage, ContactPage, HirePage } from './pages/Company';
import { EngineeringPage } from './pages/Engineering';
import { TechnologyPage } from './pages/Technology';
import { BenchmarksPage } from './pages/Benchmarks';
import { PrivacyPage, SecurityPage, TermsPage } from './pages/Trust';
import { DocsPage } from './pages/Docs';
import { UseCasesPage } from './pages/UseCases';
import { FreePage } from './pages/Free';

/** Public website pages (S32), loaded as one lazy chunk so the app shell stays small. */
const PAGES: Record<string, (p: { signedIn?: boolean }) => React.ReactElement> = {
  '/about': AboutPage, '/engineering': EngineeringPage, '/technology': TechnologyPage, '/benchmarks': BenchmarksPage,
  '/security': SecurityPage, '/privacy': PrivacyPage, '/terms': TermsPage, '/docs': DocsPage, '/use-cases': UseCasesPage,
  '/hire': HirePage, '/contact': ContactPage, '/free': FreePage,
};
export const SITE_ROUTES = Object.keys(PAGES);

export default function SiteRouter({ path, signedIn }: { path: string; signedIn: boolean }) {
  const Page = PAGES[path];
  return Page ? <Page signedIn={signedIn} /> : null;
}
