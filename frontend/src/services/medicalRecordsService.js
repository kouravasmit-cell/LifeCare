import {
  collection,
  addDoc,
  getDocs,
  query,
  where,
  orderBy,
  serverTimestamp,
} from "firebase/firestore";

import { db } from "../firebase/firebase";

// Save a patient-submitted medical record
export async function addMedicalRecord(user, formData) {
  if (!user?.uid) {
    throw new Error("User authentication is required.");
  }

  const record = {
    patientUid: user.uid,
    title: formData.title.trim(),
    category: formData.category,
    doctorName: formData.doctorName.trim(),
    hospitalName: formData.hospitalName.trim(),
    visitDate: formData.visitDate,
    diagnosis: formData.diagnosis.trim(),
    submittedByUid: user.uid,
    submittedByRole: "patient",
    verificationStatus: "unverified",
    createdAt: serverTimestamp(),
  };

  const recordsRef = collection(db, "medicalRecords");

  return addDoc(recordsRef, record);
}

// Retrieve records belonging to the signed-in patient
export async function getMedicalRecords(user) {
  if (!user?.uid) {
    throw new Error("User authentication is required.");
  }

  const recordsRef = collection(db, "medicalRecords");

  const recordsQuery = query(
    recordsRef,
    where("patientUid", "==", user.uid),
    orderBy("createdAt", "desc"),
  );

  const snapshot = await getDocs(recordsQuery);

  return snapshot.docs.map((document) => ({
    id: document.id,
    ...document.data(),
  }));
}
