export function checkDco(commits, expectedCount) {
  if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > 250) return ['PR commit count is missing or exceeds 250']
  if (!Array.isArray(commits) || commits.length !== expectedCount) return [`listed ${commits?.length ?? 0} of ${expectedCount} commits`]
  const failures = []
  for (const c of commits) {
    const id = String(c.sha ?? '').slice(0, 12)
    if (!Array.isArray(c.parents) || c.parents.length !== 1) { failures.push(`${id}: merge or malformed commit`); continue }
    const { name, email } = c.commit?.author ?? {}
    if (!name || !email || !c.commit?.message) { failures.push(`${id}: missing author or message`); continue }
    const expected = `signed-off-by: ${name} <${email}>`.toLowerCase()
    if (!c.commit.message.split('\n').some(line => line.trim().toLowerCase() === expected)) failures.push(`${id}: missing matching Signed-off-by`)
  }
  return failures
}
