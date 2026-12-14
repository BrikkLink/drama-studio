import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router";
import "./index.css";
import { Layout } from "./components/Layout";
import { useSession } from "./lib/session";
import { SECTIONS } from "./lib/sections";
import { AssetsPage } from "./pages/AssetsPage";
import { AuthPage } from "./pages/AuthPage";
import { CharacterPage } from "./pages/CharacterPage";
import { CharactersPage } from "./pages/CharactersPage";
import { ProjectPage } from "./pages/ProjectPage";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { DashboardPage } from "./pages/DashboardPage";
import { EnvironmentPage } from "./pages/EnvironmentPage";
import { EnvironmentsPage } from "./pages/EnvironmentsPage";
import { EpisodePage } from "./pages/EpisodePage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { PromptsPage } from "./pages/PromptsPage";
import { PromptPage } from "./pages/PromptPage";
import { GenerationPage, ProductionPage } from "./pages/ProductionPage";
import { ShotPage } from "./pages/ShotPage";
import { PerformancePage } from "./pages/PerformancePage";
import { MediaPage } from "./pages/MediaPage";
import { ScenePage } from "./pages/ScenePage";
import { StoryboardPage } from "./pages/StoryboardPage";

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
};

function App() {
  const { data: user, isLoading, error } = useSession();
  if (isLoading) return <div className="flex min-h-dvh items-center justify-center text-muted">Chargement…</div>;
  if (error) return <div className="flex min-h-dvh items-center justify-center p-6 text-center text-red-300">Serveur injoignable. Réessaie dans un instant.</div>;
  if (!user) return <AuthPage />;
  return (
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
        <Route path="/production/:id" element={<GenerationPage />} />
        <Route path="*" element={<DashboardPage />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
