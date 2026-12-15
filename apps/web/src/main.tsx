import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router";
import "./index.css";
// Pages chargées à la demande : le téléphone ne télécharge que ce qu'il affiche.
const AssetsPage = lazy(() => import("./pages/AssetsPage").then((m) => ({ default: m.AssetsPage })));
const CharacterPage = lazy(() => import("./pages/CharacterPage").then((m) => ({ default: m.CharacterPage })));
const CharactersPage = lazy(() => import("./pages/CharactersPage").then((m) => ({ default: m.CharactersPage })));
const ProjectPage = lazy(() => import("./pages/ProjectPage").then((m) => ({ default: m.ProjectPage })));
const EnvironmentPage = lazy(() => import("./pages/EnvironmentPage").then((m) => ({ default: m.EnvironmentPage })));
const EnvironmentsPage = lazy(() => import("./pages/EnvironmentsPage").then((m) => ({ default: m.EnvironmentsPage })));
const EpisodePage = lazy(() => import("./pages/EpisodePage").then((m) => ({ default: m.EpisodePage })));
const ProjectsPage = lazy(() => import("./pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const ProvidersPage = lazy(() => import("./pages/ProvidersPage").then((m) => ({ default: m.ProvidersPage })));
const PromptsPage = lazy(() => import("./pages/PromptsPage").then((m) => ({ default: m.PromptsPage })));
const PromptPage = lazy(() => import("./pages/PromptPage").then((m) => ({ default: m.PromptPage })));
const GenerationPage = lazy(() => import("./pages/ProductionPage").then((m) => ({ default: m.GenerationPage })));
const ProductionPage = lazy(() => import("./pages/ProductionPage").then((m) => ({ default: m.ProductionPage })));
const ShotPage = lazy(() => import("./pages/ShotPage").then((m) => ({ default: m.ShotPage })));
const PerformancePage = lazy(() => import("./pages/PerformancePage").then((m) => ({ default: m.PerformancePage })));
const MediaPage = lazy(() => import("./pages/MediaPage").then((m) => ({ default: m.MediaPage })));
const ScenePage = lazy(() => import("./pages/ScenePage").then((m) => ({ default: m.ScenePage })));
const FinalCutPage = lazy(() => import("./pages/FinalCutPage").then((m) => ({ default: m.FinalCutPage })));
const TimelinePage = lazy(() => import("./pages/FinalCutPage").then((m) => ({ default: m.TimelinePage })));
const SoundLabPage = lazy(() => import("./pages/SoundLabPage").then((m) => ({ default: m.SoundLabPage })));
const StoryboardPage = lazy(() => import("./pages/StoryboardPage").then((m) => ({ default: m.StoryboardPage })));
import { Layout } from "./components/Layout";
import { Backdrop, useAmbience } from "./components/Ambience";
import { useSession } from "./lib/session";
import { SECTIONS } from "./lib/sections";
import { AuthPage } from "./pages/AuthPage";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { DashboardPage } from "./pages/DashboardPage";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

const PAGES: Record<string, React.ReactNode> = {
  "/": <DashboardPage />,
  "/projects": <ProjectsPage />,
  "/characters": <CharactersPage />,
  "/environments": <EnvironmentsPage />,
  "/assets": <AssetsPage />,
  "/settings": <SettingsPage />,
  "/prompts": <PromptsPage />,
  "/production": <ProductionPage />,
  "/storyboard": <StoryboardPage />,
  "/final-cut": <FinalCutPage />,
  "/sound": <SoundLabPage />,
};

function App() {
  useAmbience();
  const { data: user, isLoading, error } = useSession();
  if (isLoading) return <div className="flex min-h-dvh items-center justify-center text-muted">Chargement…</div>;
  if (error) return <div className="flex min-h-dvh items-center justify-center p-6 text-center text-red-300">Serveur injoignable. Réessaie dans un instant.</div>;
  if (!user) return <AuthPage />;
  return (
    <Suspense fallback={<p className="p-4 text-muted">Chargement…</p>}>
    <Routes>
      <Route element={<Layout />}>
        {SECTIONS.map((s) => (
          <Route key={s.path} path={s.path} element={PAGES[s.path] ?? <ComingSoonPage section={s} />} />
        ))}
        <Route path="/characters/:id" element={<CharacterPage />} />
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/environments/:id" element={<EnvironmentPage />} />
        <Route path="/episodes/:id" element={<EpisodePage />} />
        <Route path="/shots/:id" element={<ShotPage />} />
        <Route path="/shots/:id/performance" element={<PerformancePage />} />
        <Route path="/settings/providers" element={<ProvidersPage />} />
        <Route path="/prompts/:id" element={<PromptPage />} />
        <Route path="/production/media" element={<MediaPage />} />
        <Route path="/scenes/:id/production" element={<ScenePage />} />
        <Route path="/timelines/:id" element={<TimelinePage />} />
        <Route path="/production/:id" element={<GenerationPage />} />
        <Route path="*" element={<DashboardPage />} />
      </Route>
    </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Backdrop />
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
