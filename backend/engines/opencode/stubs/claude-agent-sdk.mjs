const missing = (name) => () => { throw new Error(`${name} is not part of this build`) }
export default {}
export const query = missing('query')
