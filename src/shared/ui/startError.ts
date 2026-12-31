// The editor and its component tree may not have loaded yet.
export function startError(title: string, reason: string, links: [string, string][]): never {
  const section = document.createElement('section')
  section.className = 'start-error'
  section.setAttribute('role', 'alert')
  const heading = document.createElement('h1')
  heading.textContent = title
  const description = document.createElement('p')
  description.textContent = reason
  section.append(heading, description)
  for (const [label, href] of links) {
    const link = document.createElement('a')
    link.href = href
    link.textContent = label
    section.append(link)
  }
  document.getElementById('app')!.replaceChildren(section)
  throw Error(title)
}
