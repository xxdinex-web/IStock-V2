import { PageSkeleton } from "@/components/ui/page-skeleton";

// Rendered inside (app)/layout, so only the content area: the menu is already on screen.
export default function AppLoading() {
  return <PageSkeleton />;
}
