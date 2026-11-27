const constraintResponses = {
  '23502': { status: 400, message: 'A required value is missing.' },
  '23503': { status: 409, message: 'A related record is missing or is no longer available.' },
  '23505': { status: 409, message: 'A record with these details already exists.' },
  '23514': { status: 400, message: 'One or more values do not meet the required rules.' },
  '23P01': { status: 409, message: 'The requested change conflicts with an existing record.' },
}

export function databaseConstraintResponse(error) {
  if (!Object.prototype.hasOwnProperty.call(constraintResponses, error?.code)) return null
  const response = constraintResponses[error?.code]
  return { ...response }
}
