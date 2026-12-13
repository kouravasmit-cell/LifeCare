# LifeCare – Project Architecture

## 1. Project Overview

LifeCare is a Lifelong Digital Healthcare Record Management System designed to maintain an individual's medical history throughout their lifetime.

The project aims to provide a centralized platform for managing personal healthcare information, with a foundation for secure access and future healthcare record management.

## 2. Technology Stack

### Frontend

- React 19
- Vite 8
- JavaScript (JSX)
- CSS

### Backend Services

LifeCare currently uses Firebase services directly from the React frontend. A separate Node.js or Express backend is not currently implemented.

- Firebase Authentication
- Firebase Cloud Firestore
- Firebase JavaScript SDK

## 3. System Architecture

The application follows a client-to-Firebase architecture.

The React frontend communicates directly with Firebase services using the Firebase JavaScript SDK.

### Architecture Components

1. **User Interface:** Provides registration, login, dashboard navigation and profile management.
2. **React Application:** Manages application state, authentication events, dashboard sections and profile operations.
3. **Firebase Authentication:** Handles user registration, login, logout and authentication-state monitoring.
4. **Cloud Firestore:** Stores user profile information and Patient IDs.
5. **Firestore Security Rules:** Enforce authenticated ownership and validate permitted profile operations.

### Architecture Flow

```text
              User
                |
                v
       React Frontend (Vite)
                |
                v
       Firebase JavaScript SDK
                |
          +-----+------+
          |            |
          v            v
   Firebase Auth   Cloud Firestore
          |            |
          v            v
   User Identity   User Profiles
                       |
                       v
                Firestore Rules
```

## 4. Application Flow

### Registration Flow

1. User enters their name, email and password.
2. Firebase Authentication creates a new user account.
3. The application updates the Firebase Auth display name.
4. A Firestore transaction creates or retrieves the user's profile.
5. A Patient ID is generated using the Firebase Authentication UID if one does not already exist.
6. The user enters the dashboard.

### Login Flow

1. User enters their email and password.
2. Firebase Authentication verifies the credentials.
3. The application monitors authentication state using `onAuthStateChanged`.
4. The existing Firestore profile and Patient ID are retrieved or ensured.
5. The dashboard is displayed.

### Profile Management Flow

1. User opens My Profile.
2. The application displays profile information.
3. User can update their full name and phone number.
4. The application validates the entered information.
5. Updated information is saved to Firestore.
6. Firestore security rules validate the update.

## 5. Database Architecture

**Database:** Cloud Firestore

### Current Collection: `users`

**Document ID:** Firebase Authentication UID

Current profile fields:

| Field       | Description                |
| ----------- | -------------------------- |
| patientId   | Unique LifeCare Patient ID |
| fullName    | User's full name           |
| phoneNumber | User's phone number        |

### Patient ID Format

`LC-{Firebase Authentication UID}`

The Patient ID is generated using the authenticated user's unique Firebase UID. Existing valid Patient IDs are retained when the user logs in again.

## 6. Security Architecture

LifeCare currently uses Firebase Authentication and Cloud Firestore Security Rules.

The existing Firestore rules provide the following protections for the `users/{userId}` collection:

- Authentication is required for profile access.
- Users can read only their own profile.
- Users can create only their own profile.
- Patient IDs must match `LC-` followed by the authenticated user's UID.
- Existing Patient IDs cannot be changed through normal profile updates.
- Profile creation accepts only the permitted profile fields.
- Profile updates are restricted to `fullName` and `phoneNumber`.
- Profile field types and lengths are validated.
- Direct profile document deletion is disabled.

Additional frontend validation is used for profile input, including phone-number format checks.

**Current security scope:** These rules protect the user profile collection. Security rules for future medical records, doctor information and file storage have not yet been implemented.

## 7. Current Modules

### Implemented

- User registration
- User login and logout
- Firebase authentication-state monitoring
- Patient ID generation
- Patient ID persistence after login
- User profile display
- Profile editing
- Dashboard navigation

### Present as Dashboard Placeholders

- Medical Records
- Upload Reports
- Doctor Information

These sections currently display placeholder content. They do not yet provide actual medical record storage, file uploads or doctor management.

## 8. Future Architecture Enhancements

Planned enhancements include:

- Medical record management
- Secure medical report uploads
- Doctor information management
- Doctor dashboard
- Role-based access control
- Parental account permissions
- Controlled medical record sharing
- Additional Firestore collections and security rules
- Firebase Storage integration for medical documents

These features will be implemented in future development phases with appropriate access controls and data protection.

## 9. Project Structure

Current relevant frontend structure:

```text
LifeCare/
|
|-- docs/
|   |-- architecture
```
