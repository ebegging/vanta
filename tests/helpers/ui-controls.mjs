// Follow the same Settings and native disclosure controls available to a user.
// This deliberately does not force hidden, open, or style attributes in fixtures.
export async function closeSettings(page) {
  const inspector=page.locator('#inspector');
  if(await inspector.evaluate(node=>node.classList.contains('open')))
    await page.locator('#close-inspector').click();
}

export async function revealControl(page,selector) {
  const control=page.locator(selector);
  const inInspector=await control.evaluate(node=>Boolean(node.closest('#inspector')));
  if(inInspector) {
    if(!await page.locator('#inspector').evaluate(node=>node.classList.contains('open')))
      await page.locator('#open-inspector').click();
  } else if(!await control.evaluate(node=>Boolean(node.closest('dialog[open]')))) await closeSettings(page);
  // XPath returns outer ancestors first, so the next summary is reachable.
  const isSummary=await control.evaluate(node=>node.tagName==='SUMMARY');
  const ancestors=control.locator(isSummary?'xpath=parent::details/ancestor::details[not(@open)]':'xpath=ancestor::details[not(@open)]');
  while(await ancestors.count()) await ancestors.first().locator(':scope > summary').click();
  return control;
}
