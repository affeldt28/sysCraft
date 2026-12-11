export function websiteCreationSearch(search: Record<string, unknown>): { projectId?: string } {
	return typeof search.projectId === 'string' && search.projectId
		? { projectId: search.projectId }
		: {};
}
