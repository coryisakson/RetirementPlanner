import { useQuery } from "@tanstack/react-query";

interface Version {
  release?: string;
  released?: string;
  build?: string;
}

async function fetchVersion(): Promise<Version> {
  const res = await fetch("/api/version");
  if (!res.ok) throw new Error(`version check failed: ${res.status}`);
  return (await res.json()) as Version;
}

/** Which release you are looking at, for the footer. Renders nothing until the server says. */
export default function VersionLine() {
  const { data } = useQuery({ queryKey: ["version"], queryFn: fetchVersion, retry: false });
  if (!data?.release) return null;
  const build = data.build && data.build !== "dev" ? data.build.slice(0, 7) : null;
  return (
    <span data-testid="version" className="health-line">
      Version {data.release}
      {data.released ? ` · released ${data.released}` : ""}
      {build ? ` · build ${build}` : ""}
    </span>
  );
}
