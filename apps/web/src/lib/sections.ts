import {
  Clapperboard, Film, FolderKanban, Image, LayoutDashboard, Map, Music, Settings, Sparkles, Users, Workflow,
  type LucideIcon,
} from "lucide-react";

export interface Section {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Phase du cahier des charges où la section devient disponible. null = déjà disponible. */
  phase: number | null;
  /** Affichée dans la barre du bas sur mobile. */
  primary?: boolean;
}

// Les 11 espaces du cahier des charges (§8), dans l'ordre.
export const SECTIONS: Section[] = [
  { path: "/", label: "Dashboard", icon: LayoutDashboard, phase: null, primary: true },
  { path: "/projects", label: "Projets", icon: FolderKanban, phase: null },
  { path: "/characters", label: "Personnages", icon: Users, phase: null, primary: true },
  { path: "/environments", label: "Décors", icon: Map, phase: null },
  { path: "/assets", label: "Asset Vault", icon: Image, phase: null, primary: true },
  { path: "/prompts", label: "Prompt Factory", icon: Sparkles, phase: null },
  { path: "/storyboard", label: "Storyboard", icon: Clapperboard, phase: null },
  { path: "/production", label: "Production Room", icon: Workflow, phase: null },
  { path: "/sound", label: "Sound Lab", icon: Music, phase: null },
  { path: "/final-cut", label: "Final Cut", icon: Film, phase: null },
  { path: "/settings", label: "Réglages", icon: Settings, phase: null },
];
