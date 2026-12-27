import {
  chatGithubRepository, isAnswer, isCodeOnlyRequest, isCopyOrDataAsk, isExplicitDocumentRequest, isSoftwareBuildRequest, ordersRepositoryWork, projectLabel, readCodingRequest,
} from "../backend/src/services/agents/coding-request"

export { chatGithubRepository, isAnswer, isCodeOnlyRequest, isCopyOrDataAsk, isExplicitDocumentRequest, isSoftwareBuildRequest, ordersRepositoryWork }

export type CodingIntent = {
  active: boolean
  kind: "create" | "repository" | "edit" | "review" | "followup" | null
  projectName: string | null
  repositoryUrl: string | null
}

export const codingProjectName = (text: string, repositoryUrl: string | null = null): string => projectLabel(text, repositoryUrl)

/** Whether a message is about software to build or to change. The server reads it again, with the same file, and decides. */
export function detectCodingIntent(text: string, options: { hasWorkspace?: boolean; hasAttachments?: boolean; coding?: boolean; modality?: string | null } = {}): CodingIntent {
  const { active, kind, repositoryUrl } = readCodingRequest(text, options)
  return { active, kind: kind as CodingIntent["kind"], projectName: active ? codingProjectName(text, repositoryUrl) : null, repositoryUrl }
}
