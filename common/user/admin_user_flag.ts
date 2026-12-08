// Flags that admins (or the system) can put on users to mark them for special handling.
// The flags are stored as strings in the admin_user_flag table, so adding a new flag here does not require a migration.
export enum AdminUserFlagType {
    // Users with this flag are not matched in lern-fair-now until an admin removes the flag
    MATCHING_ON_HOLD = 'MATCHING_ON_HOLD',
    // Set automatically when a user sends a message containing profanity in a chat
    CHAT_OBSCENITY = 'CHAT_OBSCENITY',
    // Set automatically when a user tries to move the conversation to another platform (e.g. by sharing contact details)
    CHAT_ATTEMPT_PLATFORM_CHANGE = 'CHAT_ATTEMPT_PLATFORM_CHANGE',
    // Set in the screening tool when the identity of the user was checked
    ID_CONTROLLED = 'ID_CONTROLLED',
    // Set in the screening tool to mark users for later follow-up
    BOOKMARKED = 'BOOKMARKED',
}
