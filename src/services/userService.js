
import {
  doc,
  collection,
  writeBatch,
  serverTimestamp,
  getDoc,
  runTransaction,
} from "firebase/firestore";

import { db } from "../firebase/firebase";

// Create user and company profiles during registration
export const createUserProfile = async (uid, profile) => {
  const batch = writeBatch(db);

  // Generate a company document ID
  const companyRef = doc(collection(db, "companies"));

  // User document uses Firebase Authentication UID
  const userRef = doc(db, "users", uid);

  // Save company details
  batch.set(companyRef, {
    companyName: profile.company,
    address: profile.address,
    businessType: profile.businessType,
    phone: profile.phone,
    ownerUid: uid,
    verificationStatus: "pending",
    createdAt: serverTimestamp()
  });

  // Save user details
  batch.set(userRef, {
    uid,
    fullName: profile.name,
    email: profile.email,
    phone: profile.phone,
    companyId: companyRef.id,
    capabilities: ["provider", "seeker"],
    defaultWorkspace: profile.role,
    status: "active",
    emailVerified: false,
    createdAt: serverTimestamp()
  });

  await batch.commit();

  return {
    userId: uid,
    companyId: companyRef.id
  };
};

// Retrieve user profile during login
export const getUserProfile = async (uid) => {
  const userRef = doc(db, "users", uid);
  const userSnapshot = await getDoc(userRef);

  if (!userSnapshot.exists()) {
    const error = new Error("User profile not found.");
    error.code = "profile/not-found";
    throw error;
  }

  const userData = userSnapshot.data();
  if (typeof userData.companyId !== "string" || !userData.companyId) {
    const error = new Error("Company profile is missing from this user profile.");
    error.code = "profile/incomplete";
    throw error;
  }

  const companyRef = doc(db, "companies", userData.companyId);
  const companySnapshot = await getDoc(companyRef);

  if (!companySnapshot.exists()) {
    const error = new Error("Company profile not found.");
    error.code = "profile/incomplete";
    throw error;
  }

  const companyData = companySnapshot.data();

  return {
    ...userData,
    companyName: companyData.companyName,
    companyAddress: companyData.address,
    businessType: companyData.businessType,
    phone: companyData.phone || userData.phone || ''
  };
};

export const getUserProfileIfExists = async (uid) => {
  const userSnapshot = await getDoc(doc(db, "users", uid));
  if (!userSnapshot.exists()) return null;
  return getUserProfile(uid);
};

export const createGoogleUserProfile = async (uid, profile, emailVerified) => {
  const userRef = doc(db, "users", uid);
  const companyRef = doc(collection(db, "companies"));

  await runTransaction(db, async (transaction) => {
    const existingUser = await transaction.get(userRef);
    if (existingUser.exists()) {
      const error = new Error("A user profile already exists for this account.");
      error.code = "profile-already-exists";
      throw error;
    }

    transaction.set(companyRef, {
      companyName: profile.company,
      address: profile.address,
      businessType: profile.businessType,
      phone: profile.phone,
      ownerUid: uid,
      verificationStatus: "pending",
      createdAt: serverTimestamp()
    });

    transaction.set(userRef, {
      uid,
      fullName: profile.name,
      email: profile.email,
      phone: profile.phone,
      companyId: companyRef.id,
      capabilities: ["provider", "seeker"],
      defaultWorkspace: profile.role,
      status: "active",
      emailVerified: Boolean(emailVerified),
      createdAt: serverTimestamp()
    });
  });

  return {
    userId: uid,
    companyId: companyRef.id
  };
};
