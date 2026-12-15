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
  /** Une ligne pour le menu « Toutes les sections ». */
  hint: string;
}

// Les 11 espaces du cahier des charges (§8), dans l'ordre.
export const SECTIONS: Section[] = [
  { path: "/", hint: "Vue d'ensemble", label: "Dashboard", icon: LayoutDashboard, phase: null, primary: true },
  { path: "/projects", hint: "Séries et saisons", label: "Projets", icon: FolderKanban, phase: null },
  { path: "/characters", hint: "Ta distribution", label: "Personnages", icon: Users, phase: null, primary: true },
  { path: "/environments", hint: "Lieux réutilisables", label: "Décors", icon: Map, phase: null },
  { path: "/assets", hint: "Images, vidéos, sons", label: "Asset Vault", icon: Image, phase: null, primary: true },
  { path: "/prompts", hint: "Modèles de prompts", label: "Prompt Factory", icon: Sparkles, phase: null },
  { path: "/storyboard", hint: "Plans et mise en scène", label: "Storyboard", icon: Clapperboard, phase: null },
  { path: "/production", hint: "Générations et rendus", label: "Production Room", icon: Workflow, phase: null },
  { path: "/sound", hint: "Voix, musique, bruitages", label: "Sound Lab", icon: Music, phase: null },
  { path: "/final-cut", hint: "Montage et export", label: "Final Cut", icon: Film, phase: null },
  { path: "/settings", hint: "Compte et fournisseurs", label: "Réglages", icon: Settings, phase: null },
];
