import type { Metadata } from "next";
import DevelopersView from "./DevelopersView";

export const metadata: Metadata = { title: "API guide" };

export default function Page() {
  return <DevelopersView />;
}
