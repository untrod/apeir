import { governedStudioMutation } from "./api";

export function availableProviderId(templateId: string, providers: readonly { id: string }[]): string {
  let id = templateId;
  for (let suffix = 2; providers.some(provider => provider.id === id); suffix++) {
    id = `${templateId}-${suffix}`;
  }
  return id;
}

export async function registerProviderConnection(templateId: string, provider: {
  provider_id: string;
  name: string;
  api_base_url: string;
  model: string;
  credential_ref: string;
  capabilities: string[];
}, current: () => void) {
  const aliases: Record<string, string> = {
    anthropic: "claude",
    openai_compatible: "generic-openai-compatible",
    dashscope: "generic-openai-compatible",
    zhipu: "generic-openai-compatible",
  };
  const body = { ...provider, service: aliases[templateId] || templateId };
  await governedStudioMutation("/api/v1/providers/validate", body, current);
  current();
  await governedStudioMutation("/api/v1/providers", body, current);
}
